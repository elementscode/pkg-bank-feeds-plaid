import { db } from "@elements/app";
import {
  BankAccountKind,
  NewBankTransaction,
  listAccounts,
  recordTransactions,
  removeTransaction,
  upsertAccount,
} from "@elements/bank-feeds";
import { clientUserId, plaidOptions } from "./configure";
import { PlaidItemStatus, PlaidItemSummary, PlaidLinkUrls, SyncResult } from "./models";
import {
  PlaidAccount,
  PlaidError,
  PlaidTransaction,
  accountsGet,
  itemRemove,
  linkTokenCreate,
  publicTokenExchange,
  transactionsSync,
} from "./plaid";

/* The vendor name of every transaction and account this package writes. */
const VENDOR = "plaid";

/* Plaid's error code when the transactions changed while their pages were being read. */
const MUTATION = "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION";

/* Plaid's error code when it no longer has the Item, such as one removed in Plaid's dashboard. */
const ITEM_NOT_FOUND = "ITEM_NOT_FOUND";

/* An Item with its access token. It stays on the server. */
interface ItemRow {
  id: string;
  vendorId: string;
  accessToken: string;
  cursor: string | null;
}

function findItem(id: string): ItemRow {
  return db.query<ItemRow>`
    select
      id,
      vendorId,
      accessToken,
      cursor
    from bankFeedsPlaid.items
    where id = ${id}
  `.firstOrThrow("No linked bank has that id.");
}

/*
 * The bank's name for each Item, by Item id. The name is kept on the
 * bank-feeds account, so it is read from the Item's accounts: the first of
 * them that has one. An Item none of whose accounts has a name is left out.
 */
function institutions(): Map<string, string> {
  const names = new Map(listAccounts().map((account) => [account.id, account.institution]));

  const links = db.query<{ itemId: string; accountId: string }>`
    select
      itemId,
      accountId
    from bankFeedsPlaid.itemAccounts
    order by createdAt, id
  `.all();

  const byItem = new Map<string, string>();

  for (const link of links) {
    const name = names.get(link.accountId);

    if (name && !byItem.has(link.itemId)) {
      byItem.set(link.itemId, name);
    }
  }

  return byItem;
}

/**
 * The linked banks, without their access tokens, by the bank's name and
 * then oldest first. `status` is read from `error`: an Item with no error
 * is ok.
 *
 * @server
 */
export function listItems(): PlaidItemSummary[] {
  const rows = db.query<Omit<PlaidItemSummary, "institution">>`
    select
      id,
      vendorId,
      case
        when error is null then ${PlaidItemStatus.Ok}::text
        else ${PlaidItemStatus.Error}::text
      end as status,
      lastSyncedAt,
      error
    from bankFeedsPlaid.items
    order by createdAt, id
  `.all();

  const names = institutions();
  const items = rows.map((row) => ({ ...row, institution: names.get(row.id) ?? null }));

  /* The sort keeps the order of creation for banks with the same name. */
  return items.sort((a, b) => (a.institution ?? "").localeCompare(b.institution ?? ""));
}

/**
 * The id of the linked bank with Plaid's item id, or null. The webhook
 * uses it to find which bank to sync.
 *
 * @server
 */
export function findItemId(vendorId: string): string | null {
  const row = db.query<{ id: string }>`
    select id
    from bankFeedsPlaid.items
    where vendorId = ${vendorId}
  `.first();

  return row ? row.id : null;
}

/**
 * A link token for Plaid Link, asking for transactions and
 * `daysRequested` days of history. `urls` holds the webhook address and
 * the OAuth return address, which the caller built from the app's URL and
 * the app's routes. Each is sent to Plaid only when it is given.
 *
 * @server
 */
export function createLinkToken(urls: PlaidLinkUrls): string {
  const options = plaidOptions();

  return linkTokenCreate({
    clientName: options.clientName,
    clientUserId: clientUserId(),
    daysRequested: options.daysRequested,
    webhookUrl: urls.webhookUrl ?? "",
    redirectUri: urls.returnUrl ?? "",
  });
}

/* Plaid's subtypes of a depository account, each as a bank-feeds kind. */
const DEPOSITORY_KINDS: Record<string, BankAccountKind> = {
  "checking": BankAccountKind.Checking,
  "savings": BankAccountKind.Savings,
  "hsa": BankAccountKind.Savings,
  "cd": BankAccountKind.Savings,
  "money market": BankAccountKind.Savings,
  "paypal": BankAccountKind.Checking,
  "prepaid": BankAccountKind.Checking,
  "cash management": BankAccountKind.Checking,
  "ebt": BankAccountKind.Checking,
};

/* Plaid's subtypes of a credit account. Each is a card in bank-feeds. */
const CREDIT_SUBTYPES = ["credit card", "paypal"];

/* Plaid's account types that are not bank accounts. An account of one of them is not stored. */
const TYPES_LEFT_OUT = ["loan", "investment", "brokerage", "other"];

/**
 * Plaid's word for an account, its type and subtype, as a bank-feeds kind.
 * This is the one place Plaid's words are read. A deposit account is
 * checking or savings by its subtype, and with no subtype it is checking. A
 * credit account is a card. A loan, an investment account and Plaid's
 * "other" type are not bank accounts, and the answer for them is null. A
 * type or a subtype Plaid does not document throws, so a new word is seen
 * and never stored as a guess.
 *
 * @server
 */
export function plaidAccountKind(type: string, subtype: string | null = null): BankAccountKind | null {
  if (TYPES_LEFT_OUT.includes(type)) {
    return null;
  }

  if (type === "depository") {
    /* The subtype is a word Plaid sent, so only a name the table itself holds is looked up. */
    const known = subtype === null || Object.hasOwn(DEPOSITORY_KINDS, subtype);
    const kind = subtype === null ? BankAccountKind.Checking : DEPOSITORY_KINDS[subtype];

    if (!known || !kind) {
      throw new Error(`@elements/bank-feeds-plaid: Plaid's depository subtype "${subtype}" has no account kind.`);
    }

    return kind;
  }

  if (type === "credit") {
    if (subtype !== null && !CREDIT_SUBTYPES.includes(subtype)) {
      throw new Error(`@elements/bank-feeds-plaid: Plaid's credit subtype "${subtype}" has no account kind.`);
    }

    return BankAccountKind.Card;
  }

  throw new Error(`@elements/bank-feeds-plaid: Plaid's account type "${type}" has no account kind.`);
}

/*
 * Stores each of the Item's accounts in bank-feeds, records that the Item
 * feeds it, and returns the bank-feeds account id for each Plaid account
 * id. `institution` is the bank's name, or null to keep the name each
 * stored account has.
 */
function upsertAccounts(itemId: string, accounts: PlaidAccount[], institution: string | null): Map<string, string> {
  const ids = new Map<string, string>();

  for (const account of accounts) {
    const kind = plaidAccountKind(account.type, account.subtype ?? null);

    /* A loan or an investment account at the same login is left out. */
    if (kind === null) {
      continue;
    }

    const stored = upsertAccount({
      name: account.official_name || account.name,
      kind,
      institution: institution ?? undefined,
      mask: account.mask || undefined,
      currency: account.balances?.iso_currency_code ?? "USD",
      vendor: VENDOR,
      vendorId: account.account_id,
    });

    db.query`
      insert into bankFeedsPlaid.itemAccounts (
        itemId,
        accountId
      ) values (
        ${itemId},
        ${stored.id}
      )
      on conflict (accountId) do update
      set itemId = excluded.itemId
    `;

    ids.set(account.account_id, stored.id);
  }

  return ids;
}

/**
 * Whole cents in the bank-feeds sign. Plaid writes dollars, and positive is
 * money leaving the account. bank-feeds writes cents, and negative is money
 * leaving the account.
 */
export function plaidAmountCents(amount: number): number {
  const cents = Math.round(amount * 100);

  return cents === 0 ? 0 : -cents;
}

function rowOf(transaction: PlaidTransaction): NewBankTransaction {
  return {
    postedOn: transaction.date,
    description: transaction.name ?? transaction.merchant_name ?? "",
    amountCents: plaidAmountCents(transaction.amount),
    pending: transaction.pending,
    vendor: VENDOR,
    vendorId: transaction.transaction_id,
    raw: transaction,
  };
}

interface PageSet {
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: string[];
  cursor: string | null;
  pages: number;
  restarts: number;
}

/*
 * Reads every page since the stored cursor. When Plaid reports that the
 * transactions changed between pages, what was read is dropped and the
 * pages are read again from the stored cursor.
 */
function readPages(item: ItemRow): PageSet {
  const set: PageSet = { added: [], modified: [], removed: [], cursor: item.cursor, pages: 0, restarts: 0 };
  let more = true;

  while (more) {
    try {
      const page = transactionsSync(item.accessToken, set.cursor);

      set.added.push(...page.added);
      set.modified.push(...page.modified);
      set.removed.push(...page.removed.map((each) => each.transaction_id));

      /* Plaid answers an empty cursor while it has no transactions yet. */
      set.cursor = page.next_cursor || null;
      set.pages++;
      more = page.has_more;
    }
    catch (err) {
      if (!(err instanceof PlaidError) || err.code !== MUTATION) {
        throw err;
      }

      set.added = [];
      set.modified = [];
      set.removed = [];
      set.cursor = item.cursor;
      set.restarts++;
    }
  }

  return set;
}

/* Records a failed call on the Item, so the page shows why it stopped syncing. */
function markFailed(id: string, err: unknown): void {
  const message = err instanceof PlaidError ? err.message : "The sync failed.";

  db.query`
    update bankFeedsPlaid.items
    set error = ${message}
    where id = ${id}
  `;
}

/**
 * Syncs one linked bank: reads what Plaid added, changed and removed since
 * the stored cursor, and writes it through bank-feeds.
 *
 * - An added or changed transaction goes to `recordTransactions`, with the
 *   amount's sign turned around and the Plaid object as `raw`.
 * - A removed transaction goes to `removeTransaction`.
 * - A posted transaction that names a `pending_transaction_id` removes
 *   that pending row before it is recorded.
 *
 * The transactions and the new cursor are stored in one database
 * transaction, after every page is read, so a failure leaves the cursor
 * where it was and the next sync reads the same pages again. That
 * transaction locks the Item's row first. When two syncs of one Item read
 * the same pages, the second waits for the first, finds the cursor moved,
 * and stores nothing, because the first stored those pages.
 *
 * @server
 */
export function syncItem(id: string): SyncResult {
  const item = findItem(id);
  const accountIds = new Map<string, string>();

  for (const account of listAccounts()) {
    if (account.vendor === VENDOR && account.vendorId !== null) {
      accountIds.set(account.vendorId, account.id);
    }
  }

  let set: PageSet;
  let atPlaid: PlaidAccount[] = [];

  try {
    set = readPages(item);

    /* An account opened at the bank after the link is not stored yet. */
    if ([...set.added, ...set.modified].some((transaction) => !accountIds.has(transaction.account_id))) {
      atPlaid = accountsGet(item.accessToken).accounts;
    }
  }
  catch (err) {
    markFailed(id, err);

    throw err;
  }

  const result: SyncResult = {
    added: 0,
    changed: 0,
    unchanged: 0,
    duplicates: 0,
    removed: 0,
    pages: set.pages,
    restarts: set.restarts,
  };

  const transactions = [...set.added, ...set.modified];

  db.tx(() => {
    const locked = db.query<{ cursor: string | null }>`
      select cursor
      from bankFeedsPlaid.items
      where id = ${id}
      for update
    `.firstOrThrow("No linked bank has that id.");

    /* Another sync stored these pages while this one was reading them. */
    if (locked.cursor !== item.cursor) {
      return;
    }

    if (atPlaid.length > 0) {
      for (const [plaidId, accountId] of upsertAccounts(id, atPlaid, institutions().get(id) ?? null)) {
        accountIds.set(plaidId, accountId);
      }
    }

    for (const transactionId of set.removed) {
      result.removed += removeTransaction(VENDOR, transactionId);
    }

    const rows = new Map<string, NewBankTransaction[]>();

    for (const transaction of transactions) {
      const accountId = accountIds.get(transaction.account_id);

      /* A transaction on an account that is not a deposit or card account is not stored. */
      if (!accountId) {
        continue;
      }

      if (!transaction.pending && transaction.pending_transaction_id) {
        result.removed += removeTransaction(VENDOR, transaction.pending_transaction_id);
      }

      if (!rows.has(accountId)) {
        rows.set(accountId, []);
      }

      rows.get(accountId)!.push(rowOf(transaction));
    }

    for (const [accountId, accountRows] of rows) {
      const recorded = recordTransactions(accountId, accountRows);

      result.added += recorded.added;
      result.changed += recorded.changed;
      result.unchanged += recorded.unchanged;
      result.duplicates += recorded.duplicates;
    }

    db.query`
      update bankFeedsPlaid.items
      set
        cursor = ${set.cursor}::text,
        error = null,
        lastSyncedAt = now()
      where id = ${id}
    `;
  });

  return result;
}

/**
 * Finishes a link: exchanges the public token Plaid Link returned, stores
 * the Item with its access token, stores each of its accounts in
 * bank-feeds, and runs the first sync. Returns the linked bank's id. The
 * first sync can find no transactions yet. Plaid sends the
 * SYNC_UPDATES_AVAILABLE webhook when they are ready, and the daily job
 * reads them too.
 *
 * @server
 */
export function linkItem(publicToken: string): string {
  const exchanged = publicTokenExchange(publicToken);
  const accounts = accountsGet(exchanged.access_token);
  const institution = accounts.item?.institution_name || accounts.item?.institution_id || null;

  const id = db.tx(() => {
    const row = db.query<{ id: string }>`
      insert into bankFeedsPlaid.items (
        vendorId,
        accessToken
      ) values (
        ${exchanged.item_id},
        ${exchanged.access_token}
      )
      on conflict (vendorId) do update
      set accessToken = excluded.accessToken
      returning id
    `.firstOrThrow();

    upsertAccounts(row.id, accounts.accounts, institution);

    return row.id;
  });

  try {
    syncItem(id);
  }
  catch (err) {
    /* The link is kept. The failed first sync is on the Item, and the next sync tries again. */
    if (!(err instanceof PlaidError)) {
      throw err;
    }
  }

  return id;
}

/**
 * Unlinks a bank: tells Plaid to remove the Item, which ends its access
 * token, and deletes the stored Item. The accounts and transactions in
 * bank-feeds are kept. When Plaid answers that it no longer has the Item,
 * the stored Item is deleted too, because there is nothing left to remove
 * at Plaid.
 *
 * @server
 */
export function removeItem(id: string): void {
  const item = findItem(id);

  try {
    itemRemove(item.accessToken);
  }
  catch (err) {
    if (!(err instanceof PlaidError) || err.code !== ITEM_NOT_FOUND) {
      throw err;
    }
  }

  db.query`
    delete from bankFeedsPlaid.items
    where id = ${id}
  `;
}
