import { Request, Response, test, equal, throws, db, session } from "@elements/app";
import {
  BankAccountKind,
  listAccounts,
  listPossibleDuplicates,
  listTransactions,
  recordTransactions,
  upsertAccount,
} from "@elements/bank-feeds";
import { createHash, generateKeyPairSync, sign } from "#crypto";
import { configure, plaidOptions } from "./configure";
import { SyncItemJob } from "./jobs/sync-item";
import { BankFeedsPlaidAction, PlaidItemStatus } from "./models";
import loadLink from "./pages/link";
import { Link } from "./pages/link/template";
import loadReturn from "./pages/return";
import { Return } from "./pages/return/template";
import { finishLink, newLinkToken, syncItemNow, unlinkItem } from "./rpc";
import { PlaidError, PlaidSyncPage, PlaidTransaction, setPlaidTransport } from "./plaid";
import {
  createLinkToken,
  linkItem,
  listItems,
  plaidAccountKind,
  plaidAmountCents,
  removeItem,
  syncItem,
} from "./services";
import { handleWebhook, verifyWebhook } from "./webhook";

/* The id of the user each test signs in as: the package refuses every page and rpc function for nobody. */
const SIGNED_IN = "00000000-0000-4000-8000-0000000000aa";

/* Recorded response shapes from Plaid's Sandbox, with invented values. */
const EXCHANGE = { access_token: "access-sandbox-test", item_id: "item-test-1", request_id: "r1" };

const ACCOUNTS = {
  accounts: [
    {
      account_id: "acc-checking",
      name: "Plaid Checking",
      official_name: "Plaid Gold Standard 0% Interest Checking",
      mask: "0000",
      type: "depository",
      subtype: "checking",
      balances: { current: 110, iso_currency_code: "USD" },
    },
    {
      account_id: "acc-card",
      name: "Plaid Credit Card",
      official_name: null,
      mask: "3333",
      type: "credit",
      subtype: "credit card",
      balances: { current: 410, iso_currency_code: "USD" },
    },
    {
      account_id: "acc-loan",
      name: "Plaid Mortgage",
      official_name: null,
      mask: "8888",
      type: "loan",
      subtype: "mortgage",
      balances: { current: 56302.06, iso_currency_code: "USD" },
    },
  ],
  item: { item_id: "item-test-1", institution_id: "ins_test", institution_name: "Test Bank" },
  request_id: "r2",
};

function transaction(id: string, amount: number, more: Partial<PlaidTransaction> = {}): PlaidTransaction {
  return {
    transaction_id: id,
    account_id: "acc-checking",
    amount,
    date: "2026-12-10",
    name: `Purchase ${id}`,
    merchant_name: null,
    pending: false,
    pending_transaction_id: null,
    ...more,
  };
}

function page(more: Partial<PlaidSyncPage>): PlaidSyncPage {
  return { added: [], modified: [], removed: [], next_cursor: "", has_more: false, ...more };
}

interface Call {
  path: string;
  body: Record<string, unknown>;
}

/*
 * Answers Plaid calls from recorded responses. Each /transactions/sync
 * call takes the next entry of `pages`. An entry that is an Error is
 * thrown, as Plaid's error response would be.
 */
function plaid(pages: (PlaidSyncPage | Error)[]): Call[] {
  const calls: Call[] = [];

  setPlaidTransport((path, body) => {
    calls.push({ path, body });

    if (path === "/item/public_token/exchange") {
      return EXCHANGE;
    }

    if (path === "/accounts/get") {
      return ACCOUNTS;
    }

    if (path === "/link/token/create") {
      return { link_token: "link-sandbox-test", expiration: "2026-12-22T22:00:00Z" };
    }

    if (path === "/item/remove") {
      return { request_id: "r3" };
    }

    if (path === "/transactions/sync") {
      const next = pages.shift();

      if (!next) {
        throw new Error("The test has no more recorded pages.");
      }

      if (next instanceof Error) {
        throw next;
      }

      return next;
    }

    throw new Error(`The test has no recorded response for ${path}.`);
  });

  return calls;
}

function mutation(): PlaidError {
  return new PlaidError(
    "/transactions/sync",
    400,
    "TRANSACTIONS_ERROR",
    "TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION",
    "Underlying transaction data changed since last page was fetched.",
  );
}

function storedCursor(id: string): string | null {
  return db.query<{ cursor: string | null }>`
    select cursor
    from bankFeedsPlaid.items
    where id = ${id}
  `.firstOrThrow().cursor;
}

function amounts(): number[] {
  return listTransactions({ vendor: "plaid" }).map((each) => each.amountCents).sort((a, b) => a - b);
}

/* No page's load writes to the response. */
const response = {} as Response;

/* The message of the error the hook of refuse() throws. */
const REFUSED = "refused by the test's authorize hook";

/* Configures the package with an authorize hook that throws for one action and allows the others. */
function refuse(action: BankFeedsPlaidAction): void {
  configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {
    authorize: (asked: BankFeedsPlaidAction) => {
      if (asked === action) {
        throw new Error(REFUSED);
      }

      return true;
    },
  });
}

/* Checks that the call throws the error of the hook of refuse(). */
function refused(call: () => unknown): void {
  const err = throws(call);

  equal(err.message, REFUSED);
}

function syncCalls(calls: Call[]): Call[] {
  return calls.filter((call) => call.path === "/transactions/sync");
}

/* Runs a statement Postgres must refuse, and returns its message. */
function refusedByDatabase(run: () => unknown): string {
  return throws(() => {
    db.tx(run);
  }).message;
}

/* The bank-feeds account ids each linked bank feeds, as Plaid account ids. */
function fedAccounts(itemId: string): string[] {
  const byId = new Map(listAccounts().map((account) => [account.id, account.vendorId]));

  const links = db.query<{ accountId: string }>`
    select accountId
    from bankFeedsPlaid.itemAccounts
    where itemId = ${itemId}
  `.all();

  return links.map((link) => byId.get(link.accountId) ?? "").sort();
}

test("bank feeds plaid", () => {
  test("every account type and subtype Plaid documents has a bank-feeds kind, or is left out", () => {
    session.login(SIGNED_IN);

    const depository: [string, BankAccountKind][] = [
      ["checking", BankAccountKind.Checking],
      ["savings", BankAccountKind.Savings],
      ["hsa", BankAccountKind.Savings],
      ["cd", BankAccountKind.Savings],
      ["money market", BankAccountKind.Savings],
      ["paypal", BankAccountKind.Checking],
      ["prepaid", BankAccountKind.Checking],
      ["cash management", BankAccountKind.Checking],
      ["ebt", BankAccountKind.Checking],
    ];

    for (const [subtype, kind] of depository) {
      equal(plaidAccountKind("depository", subtype), kind);
    }

    equal(plaidAccountKind("depository"), BankAccountKind.Checking);
    equal(plaidAccountKind("credit", "credit card"), BankAccountKind.Card);
    equal(plaidAccountKind("credit", "paypal"), BankAccountKind.Card);
    equal(plaidAccountKind("credit"), BankAccountKind.Card);

    for (const type of ["loan", "investment", "brokerage", "other"]) {
      equal(plaidAccountKind(type, "mortgage"), null);
    }

    /* A word Plaid does not document is refused, not stored as a guess. */
    throws(() => plaidAccountKind("depository", "treasure chest"));

    /* A subtype named like a member of every object is not a subtype the table holds. */
    throws(() => plaidAccountKind("depository", "constructor"));
    throws(() => plaidAccountKind("depository", "__proto__"));
    throws(() => plaidAccountKind("depository", "toString"));
    throws(() => plaidAccountKind("credit", "store card"));
    throws(() => plaidAccountKind("crypto", "wallet"));
  });

  test("a Plaid amount is turned around: positive at Plaid is money leaving the account", () => {
    session.login(SIGNED_IN);

    equal(plaidAmountCents(12.34), -1234);
    equal(plaidAmountCents(-500), 50000);
    equal(plaidAmountCents(0.1 + 0.2), -30);
    equal(plaidAmountCents(0), 0);
  });

  test("the options with no environment are the sandbox's", () => {
    session.login(SIGNED_IN);

    configure({ clientId: "client", secret: "secret" }, {});

    equal(plaidOptions().environment, "sandbox");
  });

  test("the link token asks for transactions, the days of history, and the two addresses it is given", () => {
    session.login(SIGNED_IN);

    configure({
      clientId: "client",
      secret: "secret",
      environment: "sandbox",
      clientName: "Books",
    }, {
      currentUserId: () => "user-7",
    });

    const calls = plaid([]);

    const token = createLinkToken({
      webhookUrl: "https://books.example.com/t-plaid/webhook",
      returnUrl: "https://books.example.com/t-plaid/return",
    });

    equal(token, "link-sandbox-test");
    equal(calls[0].path, "/link/token/create");
    equal(calls[0].body, {
      client_name: "Books",
      language: "en",
      country_codes: ["US"],
      user: { client_user_id: "user-7" },
      products: ["transactions"],
      transactions: { days_requested: 730 },
      webhook: "https://books.example.com/t-plaid/webhook",
      redirect_uri: "https://books.example.com/t-plaid/return",
    });

    /* With no address given, Plaid is sent neither. */
    createLinkToken({});

    equal("webhook" in calls[1].body, false);
    equal("redirect_uri" in calls[1].body, false);
  });

  test("the link button's token carries the addresses of the app's linkUrls hook, and none without the hook", () => {
    session.login(SIGNED_IN);

    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {
      authorize: () => true,
      linkUrls: async () => {
        return {
          webhookUrl: "https://books.example.com/t-plaid/webhook",
          returnUrl: "https://books.example.com/t-plaid/return",
        };
      },
    });

    const calls = plaid([]);

    equal(newLinkToken(), "link-sandbox-test");
    equal(calls[0].body.webhook, "https://books.example.com/t-plaid/webhook");
    equal(calls[0].body.redirect_uri, "https://books.example.com/t-plaid/return");

    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, { authorize: () => true });
    newLinkToken();

    equal("webhook" in calls[1].body, false);
    equal("redirect_uri" in calls[1].body, false);
  });

  test("linking stores the bank, its accounts in bank-feeds and the first sync", () => {
    session.login(SIGNED_IN);

    const calls = plaid([
      page({ added: [transaction("t1", 12.34), transaction("t2", -500)], next_cursor: "c1" }),
    ]);

    const id = linkItem("public-sandbox-test");
    const accounts = listAccounts();

    equal(calls.map((call) => call.path), ["/item/public_token/exchange", "/accounts/get", "/transactions/sync"]);
    equal(calls[0].body, { public_token: "public-sandbox-test" });
    equal(accounts.map((account) => [account.kind, account.mask, account.vendor, account.vendorId]), [
      [BankAccountKind.Card, "3333", "plaid", "acc-card"],
      [BankAccountKind.Checking, "0000", "plaid", "acc-checking"],
    ]);
    equal(accounts[1].institution, "Test Bank");
    equal(amounts(), [-1234, 50000]);
    equal(storedCursor(id), "c1");
    equal(listItems().map((item) => [item.vendorId, item.institution, item.status, item.error]), [
      ["item-test-1", "Test Bank", PlaidItemStatus.Ok, null],
    ]);
    equal(JSON.stringify(listItems()).includes("access-sandbox-test"), false);
  });

  test("an item's accounts are recorded, and its bank's name is read from them", () => {
    session.login(SIGNED_IN);

    plaid([page({ next_cursor: "c1" })]);

    const id = linkItem("public-sandbox-test");

    equal(fedAccounts(id), ["acc-card", "acc-checking"]);

    /* The name is the bank-feeds account's. Changing it there changes what the linked bank is called. */
    for (const account of listAccounts()) {
      upsertAccount({ id: account.id, name: account.name, kind: account.kind, institution: "Renamed Bank" });
    }

    equal(listItems().map((item) => item.institution), ["Renamed Bank"]);

    /* Linking the same Item again keeps one row per account. */
    plaid([page({ next_cursor: "c1" })]);
    equal(linkItem("public-sandbox-test"), id);
    equal(fedAccounts(id), ["acc-card", "acc-checking"]);
  });

  test("an item has no cursor before its first sync, and no stored status", () => {
    session.login(SIGNED_IN);

    plaid([page({})]);

    const id = linkItem("public-sandbox-test");

    equal(storedCursor(id), null);
    equal(listItems().map((item) => [item.status, item.error, item.lastSyncedAt !== null]), [
      [PlaidItemStatus.Ok, null, true],
    ]);
  });

  test("the database refuses an item with an empty text, a second item with Plaid's id, and an account fed by two items", () => {
    session.login(SIGNED_IN);

    plaid([page({})]);

    const id = linkItem("public-sandbox-test");

    function insert(vendorId: string, accessToken: string): string {
      return refusedByDatabase(() => {
        db.query`
          insert into bankFeedsPlaid.items (
            vendorId,
            accessToken
          ) values (
            ${vendorId},
            ${accessToken}
          )
        `;
      });
    }

    equal(insert("item-test-1", "token").includes("items_vendor_id"), true);
    equal(insert("", "token").includes("items_vendor_id_given"), true);
    equal(insert("item-test-2", "").includes("items_access_token_given"), true);

    equal(
      refusedByDatabase(() => {
        db.query`
          update bankFeedsPlaid.items
          set cursor = ''
          where id = ${id}
        `;
      }).includes("items_cursor_given"),
      true,
    );

    equal(
      refusedByDatabase(() => {
        db.query`
          update bankFeedsPlaid.items
          set error = ''
          where id = ${id}
        `;
      }).includes("items_error_given"),
      true,
    );

    const fed = db.query<{ accountId: string }>`
      select accountId
      from bankFeedsPlaid.itemAccounts
      where itemId = ${id}
      limit 1
    `.firstOrThrow();

    equal(
      refusedByDatabase(() => {
        db.query`
          insert into bankFeedsPlaid.itemAccounts (
            itemId,
            accountId
          ) values (
            ${id},
            ${fed.accountId}
          )
        `;
      }).includes("item_accounts_account_id"),
      true,
    );
  });

  test("the Plaid object is stored as raw", () => {
    session.login(SIGNED_IN);

    plaid([page({ added: [transaction("t1", 12.34, { merchant_name: "Corner Shop" })], next_cursor: "c1" })]);
    linkItem("public-sandbox-test");

    const stored = listTransactions({ vendor: "plaid" })[0];

    equal([stored.vendor, stored.vendorId, stored.fingerprint], ["plaid", "t1", null]);
    equal(stored.description, "Purchase t1");
    equal((stored.raw as PlaidTransaction).merchant_name, "Corner Shop");
    equal((stored.raw as PlaidTransaction).amount, 12.34);
  });

  test("every page is read while has_more, and the cursor is the last page's", () => {
    session.login(SIGNED_IN);

    const calls = plaid([
      page({}),
      page({ added: [transaction("t1", 1)], next_cursor: "c1", has_more: true }),
      page({ added: [transaction("t2", 2)], next_cursor: "c2", has_more: true }),
      page({ added: [transaction("t3", 3)], next_cursor: "c3" }),
    ]);

    const id = linkItem("public-sandbox-test");
    const result = syncItem(id);

    equal(result.pages, 3);
    equal(result.added, 3);
    equal(amounts(), [-300, -200, -100]);
    equal(storedCursor(id), "c3");
    equal(syncCalls(calls).map((call) => call.body.cursor), [undefined, undefined, "c1", "c2"]);
  });

  test("the cursor is saved only after the whole page set is recorded", () => {
    session.login(SIGNED_IN);

    const calls = plaid([
      page({ added: [transaction("t0", 9)], next_cursor: "c0" }),
      page({ added: [transaction("t1", 1)], next_cursor: "c1", has_more: true }),
      new PlaidError("/transactions/sync", 400, "ITEM_ERROR", "ITEM_LOGIN_REQUIRED", "the login details of this item have changed"),
      page({ added: [transaction("t1", 1)], next_cursor: "c1", has_more: true }),
      page({ added: [transaction("t2", 2)], next_cursor: "c2" }),
    ]);

    const id = linkItem("public-sandbox-test");

    let code = "";

    try {
      syncItem(id);
    }
    catch (err) {
      code = (err as PlaidError).code;
    }

    equal(code, "ITEM_LOGIN_REQUIRED");
    equal(storedCursor(id), "c0");
    equal(amounts(), [-900]);
    equal(listItems()[0].status, PlaidItemStatus.Error);
    equal(listItems()[0].error!.includes("ITEM_LOGIN_REQUIRED"), true);

    const result = syncItem(id);

    equal(result.added, 2);
    equal(storedCursor(id), "c2");
    equal(listItems()[0].status, PlaidItemStatus.Ok);
    equal(listItems()[0].error, null);
    equal(syncCalls(calls).map((call) => call.body.cursor), [undefined, "c0", "c1", "c0", "c1"]);
  });

  test("a change during paging reads the pages again from the stored cursor", () => {
    session.login(SIGNED_IN);

    const calls = plaid([
      page({ added: [transaction("t0", 9)], next_cursor: "c0" }),
      page({ added: [transaction("t1", 1)], next_cursor: "c1", has_more: true }),
      mutation(),
      page({ added: [transaction("t1", 1), transaction("t1b", 5)], next_cursor: "d1", has_more: true }),
      page({ added: [transaction("t2", 2)], next_cursor: "d2" }),
    ]);

    const id = linkItem("public-sandbox-test");
    const result = syncItem(id);

    equal(result.restarts, 1);
    equal(result.added, 3);
    equal(amounts(), [-900, -500, -200, -100]);
    equal(storedCursor(id), "d2");
    equal(syncCalls(calls).map((call) => call.body.cursor), [undefined, "c0", "c1", "c0", "d1"]);
  });

  test("a posted transaction replaces the pending one it names", () => {
    session.login(SIGNED_IN);

    plaid([
      page({ added: [transaction("p1", 20, { pending: true })], next_cursor: "c1" }),
      page({
        added: [transaction("t1", 21.5, { pending_transaction_id: "p1", date: "2026-12-11" })],
        removed: [{ transaction_id: "p1" }],
        next_cursor: "c2",
      }),
    ]);

    const id = linkItem("public-sandbox-test");

    equal(listTransactions({ vendor: "plaid" }).map((each) => [each.vendorId, each.pending, each.reportedAt]), [
      ["p1", true, null],
    ]);

    const result = syncItem(id);
    const stored = listTransactions({ vendor: "plaid" });

    equal(result.removed, 1);
    equal(stored.map((each) => [each.vendorId, each.pending, each.amountCents]), [["t1", false, -2150]]);
    equal(stored[0].reportedAt !== null, true);
  });

  test("a posted transaction replaces its pending one when Plaid does not list the removal", () => {
    session.login(SIGNED_IN);

    plaid([
      page({ added: [transaction("p1", 20, { pending: true })], next_cursor: "c1" }),
      page({ added: [transaction("t1", 20, { pending_transaction_id: "p1" })], next_cursor: "c2" }),
    ]);

    const id = linkItem("public-sandbox-test");

    syncItem(id);

    equal(listTransactions({ vendor: "plaid" }).map((each) => each.vendorId), ["t1"]);
  });

  test("a modified transaction changes the stored row, and a removed one is deleted", () => {
    session.login(SIGNED_IN);

    plaid([
      page({ added: [transaction("t1", 10), transaction("t2", 20)], next_cursor: "c1" }),
      page({ modified: [transaction("t1", 11)], removed: [{ transaction_id: "t2" }], next_cursor: "c2" }),
    ]);

    const id = linkItem("public-sandbox-test");
    const result = syncItem(id);

    equal(result.changed, 1);
    equal(result.removed, 1);
    equal(amounts(), [-1100]);
  });

  test("a sync run twice adds nothing", () => {
    session.login(SIGNED_IN);

    const first = page({ added: [transaction("t1", 10), transaction("t2", 20)], next_cursor: "c1" });

    plaid([first, { ...first }, page({ next_cursor: "c1" })]);

    const id = linkItem("public-sandbox-test");
    const again = syncItem(id);
    const empty = syncItem(id);

    equal(again.added, 0);
    equal(again.unchanged, 2);
    equal(empty.added + empty.changed + empty.removed, 0);
    equal(amounts(), [-2000, -1000]);
  });

  test("a Plaid transaction that matches an imported CSV row is held as a possible duplicate", () => {
    session.login(SIGNED_IN);

    plaid([page({}), page({ added: [transaction("t1", 10)], next_cursor: "c1" })]);

    const id = linkItem("public-sandbox-test");
    const checking = listAccounts().find((account) => account.vendorId === "acc-checking")!;

    recordTransactions(checking.id, [
      { postedOn: "2026-12-10", description: "PURCHASE", amountCents: -1000, fingerprint: "row-1" },
    ]);

    const result = syncItem(id);

    equal(result.duplicates, 1);
    equal(listTransactions({ accountId: checking.id }).length, 1);
    equal(listPossibleDuplicates(checking.id).map((each) => [each.vendor, each.vendorId, each.matchedVendor]), [
      ["plaid", "t1", null],
    ]);
  });

  test("a loan account at the same login is not stored, and neither are its transactions", () => {
    session.login(SIGNED_IN);

    plaid([
      page({
        added: [transaction("t1", 10), transaction("t2", 900, { account_id: "acc-loan" })],
        next_cursor: "c1",
      }),
    ]);

    linkItem("public-sandbox-test");

    equal(listAccounts().map((account) => account.vendorId), ["acc-card", "acc-checking"]);
    equal(amounts(), [-1000]);
  });

  test("unlinking removes the item at Plaid and keeps the stored transactions", () => {
    session.login(SIGNED_IN);

    const calls = plaid([page({ added: [transaction("t1", 10)], next_cursor: "c1" })]);
    const id = linkItem("public-sandbox-test");

    removeItem(id);

    equal(calls[calls.length - 1], { path: "/item/remove", body: { access_token: "access-sandbox-test" } });
    equal(listItems().length, 0);
    equal(fedAccounts(id), []);
    equal(listAccounts().length, 2);
    equal(amounts(), [-1000]);
  });

  test("the sync job syncs its item", () => {
    session.login(SIGNED_IN);

    plaid([page({}), page({ added: [transaction("t1", 10)], next_cursor: "c1" })]);

    const id = linkItem("public-sandbox-test");
    const job = new SyncItemJob({ itemId: id });

    job.run();

    equal(amounts(), [-1000]);
  });

  test("a webhook is accepted only with Plaid's signature over its body", () => {
    session.login(SIGNED_IN);

    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = pair.publicKey.export({ format: "jwk" });
    const now = new Date("2026-12-22T12:00:00Z");
    const body = Buffer.from('{\n  "webhook_type": "TRANSACTIONS",\n  "webhook_code": "SYNC_UPDATES_AVAILABLE"\n}');
    let keyCalls = 0;

    /* The key id is new on each run, because verifyWebhook keeps a fetched key by its id. */
    const kid = `kid-${Date.now()}`;

    setPlaidTransport((path, request) => {
      keyCalls++;

      if (path !== "/webhook_verification_key/get") {
        throw new Error(`Unexpected call to ${path}.`);
      }

      const expired = String(request.key_id).endsWith("-expired") ? 1766000000 : null;

      return { key: { ...jwk, alg: "ES256", kid: request.key_id, use: "sig", created_at: 1765000000, expired_at: expired } };
    });

    function part(value: object): string {
      return Buffer.from(JSON.stringify(value)).toString("base64url");
    }

    function jwt(kid: string, iat: number, signedBody: Buffer, alg: string = "ES256"): string {
      const head = part({ alg, kid, typ: "JWT" });
      const payload = part({ iat, request_body_sha256: createHash("sha256").update(signedBody).digest("hex") });
      const signature = sign("sha256", Buffer.from(`${head}.${payload}`), { key: pair.privateKey, dsaEncoding: "ieee-p1363" });

      return `${head}.${payload}.${signature.toString("base64url")}`;
    }

    const iat = now.getTime() / 1000 - 30;

    verifyWebhook(body, jwt(kid, iat, body), now);
    verifyWebhook(body, jwt(kid, iat, body), now);

    /* The key is read from Plaid once and kept. */
    equal(keyCalls, 1);

    throws(() => verifyWebhook(body, undefined, now));
    throws(() => verifyWebhook(Buffer.from("{}"), jwt(kid, iat, body), now));
    throws(() => verifyWebhook(body, jwt(kid, iat - 600, body), now));
    throws(() => verifyWebhook(body, jwt(kid, iat, body, "HS256"), now));
    throws(() => verifyWebhook(body, jwt(`${kid}-expired`, iat, body), now));

    const forged = jwt(kid, iat, body).split(".");

    forged[1] = part({ iat, request_body_sha256: createHash("sha256").update("{}").digest("hex") });

    throws(() => verifyWebhook(Buffer.from("{}"), forged.join("."), now));

    /* A key fetched more than an hour ago is read from Plaid again, so a key Plaid expired since is refused. */
    const later = new Date(now.getTime() + 2 * 60 * 60_000);
    const before = keyCalls;

    verifyWebhook(body, jwt(kid, later.getTime() / 1000 - 30, body), later);
    equal(keyCalls, before + 1);
  });

  test("with no Plaid secret, or one of only spaces, no webhook is accepted and nothing is sent to Plaid", () => {
    session.login(SIGNED_IN);

    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const now = new Date("2026-12-22T12:00:00Z");
    const body = Buffer.from('{"webhook_type":"TRANSACTIONS","webhook_code":"SYNC_UPDATES_AVAILABLE"}');

    function part(value: object): string {
      return Buffer.from(JSON.stringify(value)).toString("base64url");
    }

    /* A JWT in Plaid's form, signed by a key Plaid does not have. Its key id is new on each run. */
    function jwt(kid: string): string {
      const head = part({ alg: "ES256", kid, typ: "JWT" });

      const payload = part({
        iat: now.getTime() / 1000 - 30,
        request_body_sha256: createHash("sha256").update(body).digest("hex"),
      });

      const signature = sign("sha256", Buffer.from(`${head}.${payload}`), { key: pair.privateKey, dsaEncoding: "ieee-p1363" });

      return `${head}.${payload}.${signature.toString("base64url")}`;
    }

    /* The transport that posts to Plaid: it refuses before it sends when the app has no keys. */
    setPlaidTransport();

    const secrets = ["", "   "];

    for (let at = 0; at < secrets.length; at++) {
      configure({ clientId: "client", secret: secrets[at], environment: "sandbox" }, { authorize: () => true });

      const name = `secret ${JSON.stringify(secrets[at])}`;
      const kid = `kid-unset-${at}-${Date.now()}`;

      equal(throws(() => verifyWebhook(body, jwt(kid), now)).message.includes("pass clientId and secret"), true, name);
      equal(throws(() => verifyWebhook(body, "", now)).name, "WebhookError", name);
      equal(throws(() => verifyWebhook(body, undefined, now)).name, "WebhookError", name);
      equal(throws(() => linkItem("public-sandbox-test")).message.includes("pass clientId and secret"), true, name);
    }

    equal(listItems().length, 0);

    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, { authorize: () => true });
  });

  test("unlinking a bank Plaid no longer has deletes the stored item", () => {
    session.login(SIGNED_IN);

    plaid([page({ added: [transaction("t1", 10)], next_cursor: "c1" })]);

    const id = linkItem("public-sandbox-test");

    setPlaidTransport((path) => {
      throw new PlaidError(path, 400, "INVALID_INPUT", "ITEM_NOT_FOUND", "The Item you requested cannot be found.");
    });

    removeItem(id);

    equal(listItems().length, 0);
    equal(amounts(), [-1000]);
  });

  test("unlinking keeps the stored item when Plaid fails for another reason", () => {
    session.login(SIGNED_IN);

    plaid([page({ added: [transaction("t1", 10)], next_cursor: "c1" })]);

    const id = linkItem("public-sandbox-test");

    setPlaidTransport((path) => {
      throw new PlaidError(path, 500, "API_ERROR", "INTERNAL_SERVER_ERROR", "An unexpected error occurred.");
    });

    throws(() => removeItem(id));
    equal(listItems().length, 1);
  });

  test("a sync whose pages another sync stored while it was reading them stores nothing", () => {
    session.login(SIGNED_IN);

    plaid([page({ added: [transaction("t1", 10)], next_cursor: "c1" })]);

    const id = linkItem("public-sandbox-test");

    /* While this sync reads its page, another sync of the same bank finishes and moves the cursor. */
    setPlaidTransport((path) => {
      if (path !== "/transactions/sync") {
        throw new Error(`Unexpected call to ${path}.`);
      }

      db.query`
        update bankFeedsPlaid.items
        set cursor = 'c2'
        where id = ${id}
      `;

      return page({ added: [transaction("t2", 20)], next_cursor: "c2" });
    });

    const result = syncItem(id);

    equal([result.added, result.pages], [0, 1]);
    equal(amounts(), [-1000]);
  });

  test("a failed read of the bank's accounts during a sync is recorded on the item", () => {
    session.login(SIGNED_IN);

    plaid([page({})]);

    const id = linkItem("public-sandbox-test");

    setPlaidTransport((path) => {
      if (path === "/transactions/sync") {
        return page({ added: [transaction("t9", 10, { account_id: "acc-new" })], next_cursor: "c1" });
      }

      throw new PlaidError(path, 400, "ITEM_ERROR", "ITEM_LOGIN_REQUIRED", "The login details of this item have changed.");
    });

    let code = "";

    /* The call is not wrapped in throws(), which undoes what the call wrote. */
    try {
      syncItem(id);
    }
    catch (err) {
      code = (err as PlaidError).code;
    }

    equal(code, "ITEM_LOGIN_REQUIRED");
    equal(listItems()[0].status, PlaidItemStatus.Error);
  });

  test("SYNC_UPDATES_AVAILABLE for a linked bank schedules its sync job", () => {
    session.login(SIGNED_IN);

    plaid([page({})]);
    linkItem("public-sandbox-test");

    const jobId = handleWebhook({
      webhook_type: "TRANSACTIONS",
      webhook_code: "SYNC_UPDATES_AVAILABLE",
      item_id: "item-test-1",
    });

    equal(typeof jobId, "string");
    equal(handleWebhook({ webhook_type: "TRANSACTIONS", webhook_code: "SYNC_UPDATES_AVAILABLE", item_id: "other" }), null);
    equal(handleWebhook({ webhook_type: "ITEM", webhook_code: "ERROR", item_id: "item-test-1" }), null);
  });

  test("the pages refuse without authorize, and the link page lists the linked banks", () => {
    session.login(SIGNED_IN);

    plaid([page({})]);
    linkItem("public-sandbox-test");

    const request = { params: {} } as unknown as Request;

    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {});

    throws(() => {
      loadLink(request, response);
    });

    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {
      authorize: () => true,
    });

    const html = new Link({ data: loadLink(request, response) }).toHtml();

    equal(html.includes("Test Bank"), true);
    equal(html.includes("Link a bank"), true);
    equal(html.includes("access-sandbox-test"), false);
    equal(loadReturn(request, response).returning, true);

    const returned = new Return({ data: loadReturn(request, response), links: { link: "/t-link" } }).toHtml();

    equal(returned.includes("Finishing the link with your bank."), true);
  });

  test("neither page renders a link: the return page's one link is where its handler goes", () => {
    session.login(SIGNED_IN);

    plaid([page({})]);
    linkItem("public-sandbox-test");
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, { authorize: () => true });

    const request = { params: {} } as unknown as Request;
    const link = new Link({ data: loadLink(request, response) }).toHtml();
    const returned = new Return({ data: loadReturn(request, response), links: { link: "/t-link" } }).toHtml();

    /* The value of every href and action attribute of the two pages. */
    const targets = [...`${link}${returned}`.matchAll(/\s(?:href|action)=(['"])(.*?)\1/g)].map((each) => each[2]);

    equal(targets, []);
  });

  test("a hook that takes no argument is accepted and allows every action", () => {
    session.login(SIGNED_IN);

    plaid([]);
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, { authorize: () => true });

    equal(loadLink({ params: {} } as unknown as Request, response).items.length, 0);
    equal(newLinkToken(), "link-sandbox-test");
  });

  test("a hook that refuses Read refuses the link page and the return page and no other action", () => {
    session.login(SIGNED_IN);

    plaid([]);
    refuse(BankFeedsPlaidAction.Read);

    const request = { params: {} } as unknown as Request;

    refused(() => loadLink(request, response));
    refused(() => loadReturn(request, response));

    /* An action the hook allows is not refused. */
    equal(newLinkToken(), "link-sandbox-test");
  });

  test("a hook that refuses Read refuses finishLink, syncItemNow and unlinkItem, which return the page's data, and Plaid is not called", () => {
    session.login(SIGNED_IN);

    const calls = plaid([page({}), page({})]);
    const id = linkItem("public-sandbox-test");
    const before = calls.length;

    refuse(BankFeedsPlaidAction.Read);

    /* Each used to return the linked banks to a person who may sync or link and may not read. */
    refused(() => finishLink("public-sandbox-test"));
    refused(() => syncItemNow(id));
    refused(() => unlinkItem(id));

    equal(calls.length, before);
    equal(listItems().map((item) => item.id), [id]);
  });

  test("finishLink stores the bank's name Plaid answers, never a second value the browser sends", async () => {
    session.login(SIGNED_IN);
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, { authorize: () => true });

    /* A CSV account of another bank with the mask and kind of the Plaid checking account. */
    const other = upsertAccount({ name: "Other Checking", kind: BankAccountKind.Checking, institution: "Other Bank", mask: "0000" });

    plaid([page({})]);

    /* The browser sends the other bank's name after the token, as the function took it before. */
    const sent = finishLink as unknown as (publicToken: string, institutionName: string) => unknown;

    await sent("public-sandbox-test", "Other Bank");

    const accounts = listAccounts();

    /* Plaid's answer names Test Bank, so the link made its own accounts and took over none. */
    equal(accounts.filter((account) => account.vendor === "plaid").map((account) => account.institution), ["Test Bank", "Test Bank"]);
    equal(accounts.filter((account) => account.id === other.id).map((account) => [account.institution, account.vendor]), [["Other Bank", null]]);
  });

  test("a hook that refuses Link refuses the link token, finishing a link and unlinking and no other action", () => {
    session.login(SIGNED_IN);

    const calls = plaid([page({}), page({})]);
    const id = linkItem("public-sandbox-test");
    const before = calls.length;

    refuse(BankFeedsPlaidAction.Link);

    refused(() => newLinkToken());
    refused(() => finishLink("public-sandbox-test"));
    refused(() => unlinkItem(id));
    equal(calls.length, before);
    equal(listItems().length, 1);

    /* An action the hook allows is not refused. */
    equal(syncItemNow(id).items.length, 1);
  });

  test("a hook that refuses Sync refuses a sync started by a person and no other action", () => {
    session.login(SIGNED_IN);

    const calls = plaid([page({})]);
    const id = linkItem("public-sandbox-test");
    const before = calls.length;

    refuse(BankFeedsPlaidAction.Sync);

    refused(() => syncItemNow(id));
    equal(calls.length, before);

    /* An action the hook allows is not refused. */
    equal(unlinkItem(id).items.length, 0);
  });
});
