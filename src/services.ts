import { db } from "@elements/app";
import {
  BankAccountKind,
  NewBankTransaction,
  listAccounts,
  recordTransactions,
  removeTransaction,
  upsertAccount,
} from "@elements/bank-feeds";
import { plaidHooks, plaidOptions } from "./configure";
import { PlaidItemSummary, SyncResult } from "./models";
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
import { settle } from "./settle";

/* The source name of every transaction and account this package writes. */
const SOURCE = "plaid";

/* Plaid's error code when the transactions changed while their pages were being read. */
const MUTATION = "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION";

/* An Item with its access token. It stays on the server. */
interface ItemRow {
  id: string;
  itemId: string;
  accessToken: string;
  institution: string;
  cursor: string;
}

function findItem(id: string): ItemRow {
  return db.query<ItemRow>`
    select
      id,
      itemId,
      accessToken,
      institution,
      cursor
    from bankFeedsPlaid.items
    where id = ${id}
  `.firstOrThrow("No linked bank has that id.");
}

/**
 * The linked banks, without their access tokens.
 *
 * @server
 */
export function listItems(): PlaidItemSummary[] {
  return db.query<PlaidItemSummary>`
    select
      id,
      itemId,
      institution,
      status,
      lastSyncedAt,
      error
    from bankFeedsPlaid.items
    order by institution, createdAt
  `.all();
}

/**
 * The id of the linked bank with Plaid's item id, or null. The webhook
 * uses it to find which bank to sync.
 *
 * @server
 */
export function findItemId(plaidItemId: string): string | null {
  const row = db.query<{ id: string }>`
    select id
    from bankFeedsPlaid.items
    where itemId = ${plaidItemId}
  `.first();

  return row ? row.id : null;
}

/**
 * A link token for Plaid Link, asking for transactions and
 * `daysRequested` days of history, with the webhook address and the OAuth
 * return address when they are set.
 *
 * @server
 */
export function createLinkToken(): string {
  const options = plaidOptions();
  const currentUserId = plaidHooks().currentUserId;

  return linkTokenCreate({
    clientName: options.clientName,
    clientUserId: currentUserId ? settle(currentUserId()) : "owner",
    daysRequested: options.daysRequested,
    webhookUrl: options.webhookUrl,
    redirectUri: options.redirectUri,
  });
}

/* A Plaid account type and subtype as a bank-feeds kind. */
function kindOf(account: PlaidAccount): BankAccountKind {
  if (account.type === "credit") {
    return "card";
  }

  if (account.subtype === "savings" || account.subtype === "money market" || account.subtype === "cd") {
    return "savings";
  }

  return "checking";
}

/*
 * Stores each of the Item's accounts in bank-feeds and returns the
 * bank-feeds account id for each Plaid account id.
 */
function upsertAccounts(accounts: PlaidAccount[], institution: string): Map<string, string> {
  const ids = new Map<string, string>();

  for (const account of accounts) {
    /* Only deposit and card accounts are bank accounts. A loan or an
       investment account at the same login is left out. */
    if (account.type !== "depository" && account.type !== "credit") {
      continue;
    }

    const stored = upsertAccount({
      name: account.official_name || account.name,
      kind: kindOf(account),
      institution,
      mask: account.mask ?? "",
      currency: account.balances?.iso_currency_code ?? "USD",
      vendor: SOURCE,
      vendorId: account.account_id,
    });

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
    source: SOURCE,
    sourceId: transaction.transaction_id,
    raw: transaction,
  };
}

interface PageSet {
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: string[];
  cursor: string;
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
      set.cursor = page.next_cursor;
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
    set
      status = 'error',
      error = ${message}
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
 * where it was and the next sync reads the same pages again.
 *
 * @server
 */
export function syncItem(id: string): SyncResult {
  const item = findItem(id);
  let set: PageSet;

  try {
    set = readPages(item);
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
  const accountIds = new Map<string, string>();

  for (const account of listAccounts()) {
    if (account.vendor === SOURCE) {
      accountIds.set(account.vendorId, account.id);
    }
  }

  /* An account opened at the bank after the link is not stored yet. */
  if (transactions.some((transaction) => !accountIds.has(transaction.account_id))) {
    const fresh = upsertAccounts(accountsGet(item.accessToken).accounts, item.institution);

    for (const [plaidId, accountId] of fresh) {
      accountIds.set(plaidId, accountId);
    }
  }

  db.tx(() => {
    for (const transactionId of set.removed) {
      result.removed += removeTransaction(SOURCE, transactionId);
    }

    const rows = new Map<string, NewBankTransaction[]>();

    for (const transaction of transactions) {
      const accountId = accountIds.get(transaction.account_id);

      /* A transaction on an account that is not a deposit or card account is not stored. */
      if (!accountId) {
        continue;
      }

      if (!transaction.pending && transaction.pending_transaction_id) {
        result.removed += removeTransaction(SOURCE, transaction.pending_transaction_id);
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
        cursor = ${set.cursor},
        status = 'ok',
        error = '',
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
export function linkItem(publicToken: string, institutionName: string = ""): string {
  const exchanged = publicTokenExchange(publicToken);
  const accounts = accountsGet(exchanged.access_token);
  const institution = institutionName || accounts.item?.institution_name || accounts.item?.institution_id || "";

  const id = db.tx(() => {
    const row = db.query<{ id: string }>`
      insert into bankFeedsPlaid.items (
        itemId,
        accessToken,
        institutionId,
        institution
      ) values (
        ${exchanged.item_id},
        ${exchanged.access_token},
        ${accounts.item?.institution_id ?? ""},
        ${institution}
      )
      on conflict (itemId) do update
      set
        accessToken = excluded.accessToken,
        institution = excluded.institution
      returning id
    `.firstOrThrow();

    upsertAccounts(accounts.accounts, institution);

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
 * Syncs every linked bank and returns what each sync did, by linked bank
 * id. A bank whose sync fails is marked with the error and the others
 * still sync.
 *
 * @server
 */
export function syncAllItems(): Record<string, SyncResult | null> {
  const results: Record<string, SyncResult | null> = {};

  for (const item of listItems()) {
    try {
      results[item.id] = syncItem(item.id);
    }
    catch (err) {
      if (!(err instanceof PlaidError)) {
        throw err;
      }

      results[item.id] = null;
    }
  }

  return results;
}

/**
 * Unlinks a bank: tells Plaid to remove the Item, which ends its access
 * token, and deletes the stored Item. The accounts and transactions in
 * bank-feeds are kept.
 *
 * @server
 */
export function removeItem(id: string): void {
  const item = findItem(id);

  itemRemove(item.accessToken);

  db.query`
    delete from bankFeedsPlaid.items
    where id = ${id}
  `;
}
