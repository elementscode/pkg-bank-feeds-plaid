# @elements/bank-feeds-plaid

Links bank accounts through Plaid and syncs their transactions into
`@elements/bank-feeds`. It peer-depends on `@elements/bank-feeds` and writes
accounts and transactions only through the functions that package exports.
Every call to Plaid is made with `fetch`. Plaid Link is loaded in the browser
from Plaid's script address.

## Integration

Each block below is copied from the `saas` scaffold, where the build
type checks it.

### Install

```bash Terminal
elements install @elements/bank-feeds-plaid
```

`@elements/bank-feeds` is a peer dependency, so `elements install` installs
bank-feeds too when the app does not have it. Add bank-feeds to the app
first, from the "Integration" section of its README.

### Config Keys

```jsoc config.jsoc
bankFeedsPlaid: {
  clientId: env("PLAID_CLIENT_ID", ""),
  secret: env("PLAID_SECRET", ""),
  environment: env("PLAID_ENV", "sandbox"),
  daysRequested: 730,
  clientName: "SaaS Business",
},
```

The app builds and starts in development with `clientId` and `secret`
empty, and the link page lists the linked banks. The "Link a bank" button
needs both values: with either one empty, the package throws an `Error` that
names the two options before it calls Plaid. To link a bank in development,
put the client id and the sandbox secret from the keys page of the Plaid
dashboard in `config/env/development.env` as `PLAID_CLIENT_ID` and
`PLAID_SECRET`, and leave `PLAID_ENV` as `sandbox`. Plaid's sandbox links
test banks that Plaid makes up.

Production needs `PLAID_CLIENT_ID`, the production secret as `PLAID_SECRET`
and `PLAID_ENV=production`, set in the deploy machine's environment.
`daysRequested` is the days of history asked for when a bank is linked, and
`clientName` is the app name Plaid Link shows.

No key holds a path or an address. The app's `index.ts` decides where the
two pages and the webhook are, and the app's `linkUrls` hook, in "Setup"
below, gives Plaid the webhook address and the OAuth return address.

### Setup

The `configure` call goes in the app's `setup/packages.ts`, which the web
server, the job worker and the tests all run. `config.jsoc` types
`environment` as a string and the package types it as `"sandbox"` or
`"production"`, so the app casts the options, and `configure` throws on any
other value when the app starts.

```ts setup/packages.ts
import config from "#config";
import { getAppUrl, isDeployMachine } from "@elements/app";
import * as auth from "@elements/auth";
import * as bankFeedsPlaid from "@elements/bank-feeds-plaid";
import type { BankFeedsPlaidOptions, PlaidLinkUrls } from "@elements/bank-feeds-plaid";
import { authorizeBankFeedsPlaid } from "#app/shared/guard";

/* The id of the signed-in user, or null for nobody. Several packages ask. */
function currentUserId(): string | null {
  return auth.currentUser()?.id ?? null;
}

/*
 * The two addresses Plaid is given with a link token: the app's URL and the
 * paths index.ts gives the webhook and the return page. On a local machine
 * Plaid is given neither, because it cannot post to the machine and refuses
 * a return address that is not listed in its dashboard.
 */
function plaidLinkUrls(): PlaidLinkUrls {
  if (!isDeployMachine()) {
    return {};
  }

  return {
    webhookUrl: `${getAppUrl()}/b/bank/plaid/webhook`,
    returnUrl: `${getAppUrl()}/b/bank/plaid/return`,
  };
}

bankFeedsPlaid.configure(config.bankFeedsPlaid as BankFeedsPlaidOptions, {
  authorize: authorizeBankFeedsPlaid,
  currentUserId: () => currentUserId() ?? "owner",
  linkUrls: plaidLinkUrls,
});
```

The package calls `linkUrls` on the server each time the "Link a bank"
button asks for a link token. `returnUrl` is the address a bank's OAuth
sign in returns to. List the same address in the Plaid dashboard.

### Routes

The package has two pages and one router. The app routes the link page and
the return page at paths of its own choice, and mounts the router at any
path. The router has one route relative to that path, `POST /webhook`,
which Plaid posts to. The two addresses of the `linkUrls` hook in "Setup"
are the return page's route and the router's path with `/webhook`.

```ts index.ts
import * as bankFeedsPlaid from "@elements/bank-feeds-plaid";
import { router as bankFeedsPlaidRouter } from "@elements/bank-feeds-plaid/router";
import bankLink from "#app/pages/bank/link";
import bankReturn from "#app/pages/bank/return";

app.route("/b/bank/plaid", bankLink);
app.route("/b/bank/plaid/return", bankReturn);
app.route("/b/bank/plaid/*", bankFeedsPlaidRouter);

// Plaid sends a webhook when a bank has new transactions. The daily sync
// covers a webhook that never arrived.
app.cron("every day at 5am", "plaid sync", () => bankFeedsPlaid.scheduleDailySync());
```

The webhook has no session and checks Plaid's signature. An app whose
middleware sends every signed-out request to sign in lists the webhook's path
with its public paths, as `app/shared/routes.ts` of the `saas` scaffold does:

```ts app/shared/routes.ts
const PUBLIC = [
  "/b/bank/plaid/webhook",
];
```

Each of the two pages is a wrapper page of the app: a folder with two
files. `index.ts` calls the package's `load(req, res)`, and `template.ehtml`
holds `<html>`, the app's layout and the package's template. The link page
of the `saas` scaffold is below, with the title the app's menu gives the page.
The return page imports `@elements/bank-feeds-plaid/pages/return`, and its
template is `Return` with the data type `ReturnData`. `Return` also takes
`links`, with the path of the link page, where the browser goes when the
link is finished. `shellFor`, `Shell`, `SiteLayout`, the favicon and
`style.css` are the app's own files.

```ts app/pages/bank/link/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/bank-feeds-plaid/pages/link";
import { shellFor } from "#app/shared/shell";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({
    shell: shellFor(req),
    // The page's title and heading are the name the sidebar gives the page.
    data: { ...load(req, res), title: "Link a Bank" },
  });
}
```

```ehtml app/pages/bank/link/template.ehtml
import "./style.css";
import favicon from "#app/shared/assets/favicons/favicon.svg";
import type { LinkData } from "@elements/bank-feeds-plaid/pages/link";
import { Link } from "@elements/bank-feeds-plaid/pages/link/template";
import { Shell } from "#app/shared/site";
import { SiteLayout } from "#app/shared/templates/site-layout";

<html lang="en" class="page-bank-link" (
  shell: Shell = { sidebarOpen: true, userName: "" },
  data: LinkData,
)>
  <head>
    <title>{data.title}</title>
    <meta name="description" content="Link a bank through Plaid.">
    <link rel="icon" type="image/svg+xml" href={favicon} />
  </head>
  <body>
    <SiteLayout {shell} active="link">
      <Link {data} />
    </SiteLayout>
  </body>
</html>
```

The return page's template passes the link page's path:

```ehtml app/pages/bank/return/template.ehtml
<Return {data} links={{ link: "/b/bank/plaid" }} />
```

`links` is required, so a return page that leaves it out does not compile.
The link page links to no other page and takes no `links`.

### Menu

The link page has one menu entry, in the list of the app's menu file,
`app/shared/templates/site-layout/index.ehtml`. The return page has no
entry, because only a bank's OAuth sign in opens it.

```ts app/shared/templates/site-layout/index.ehtml
{ page: "link", label: "Link a Bank", href: "/b/bank/plaid", icon: "link" },
```

### Hooks

The package connects to `@elements/bank-feeds` with no hook. It imports
bank-feeds and writes each account and transaction through the functions
bank-feeds exports, so the hooks the app passed to `bankFeeds.configure`,
such as `onTransaction`, report each Plaid transaction to the app.

`authorize` and `currentUserId` connect the package to `@elements/auth`.
`currentUserId`, in the `configure` call above, returns the id the package
sends to Plaid for the person who links a bank. The package passes
`authorize` a `BankFeedsPlaidAction` and allows the action only when the
hook returns `true`. The `saas` scaffold keeps one row for each action in
`app/shared/guard.ts`. `FINANCE` is the app's list of role names,
`["employee", "finance"]`.

```ts app/shared/guard.ts
import { BankFeedsPlaidAction } from "@elements/bank-feeds-plaid/models";
import * as auth from "@elements/auth";
import { FINANCE } from "./access";

const BANK_FEEDS_PLAID: Record<BankFeedsPlaidAction, string[]> = {
  [BankFeedsPlaidAction.Read]: FINANCE,
  [BankFeedsPlaidAction.Link]: FINANCE,
  [BankFeedsPlaidAction.Sync]: FINANCE,
};

/** @server */
export function authorizeBankFeedsPlaid(action: BankFeedsPlaidAction): boolean {
  auth.requireRoles(BANK_FEEDS_PLAID[action]);

  return true;
}
```

## Tables

In the Postgres schema `bankFeedsPlaid`, made by one migration. Every table
has `id`, `createdAt` and `updatedAt`. A column that can be empty is null when
it is empty, never `''`.

| Table | Columns |
|---|---|
| `items` | One row per linked bank login, which Plaid calls an Item: `vendorId` (Plaid's id for the Item, unique), `accessToken`, `cursor` (null before the first sync), `lastSyncedAt` (null before the first sync), `error` (null when the last call worked). |
| `itemAccounts` | The bank-feeds accounts an Item feeds: `itemId` (deleted with its Item), `accountId` (the id of a row of `bankFeeds.accounts`, a plain `uuid` with no foreign key, unique). |

Three things are read and not stored:

- An Item's status. `PlaidItemStatus.Ok` (`"ok"`) when `error` is null, and
  `PlaidItemStatus.Error` (`"error"`) when it is not. `listItems` computes it.
- The bank's name. It is `institution` on the bank-feeds account, because an
  account that only takes CSV files has a bank and no Item. `listItems`
  reads it from the Item's accounts.
- Plaid's id for an account. It is `vendorId` on the bank-feeds account,
  with `vendor` `"plaid"`.

The access token is never logged and never sent to the browser.

## Enums

The package has no Postgres enum. Plaid's words for an account, its `type` and `subtype`, are read in one
function, `plaidAccountKind`, and stored as bank-feeds' `BankAccountKind`:

| Plaid `type` | Plaid `subtype` | Stored as |
|---|---|---|
| `depository` | `checking`, `paypal`, `prepaid`, `cash management`, `ebt`, or none | `BankAccountKind.Checking` |
| `depository` | `savings`, `hsa`, `cd`, `money market` | `BankAccountKind.Savings` |
| `credit` | `credit card`, `paypal`, or none | `BankAccountKind.Card` |
| `loan`, `investment`, `brokerage`, `other` | any | Not stored. |

A type or subtype that is not in the table throws.

## Configuration

"Integration" above has the `configure` call as an app writes it.

```ts
configure(opts?: BankFeedsPlaidOptions, hooks?: BankFeedsPlaidHooks): void
```

| Option | Type | Default | Meaning |
|---|---|---|---|
| `clientId` | `string` | `""` | The Plaid client id. A call to Plaid throws while it is empty. |
| `secret` | `string` | `""` | The Plaid secret for the environment. A call to Plaid throws while it is empty. |
| `environment` | `"sandbox" \| "production"` | `"sandbox"` | Calls go to `https://<environment>.plaid.com`. |
| `daysRequested` | `number` | `730` | Days of history asked for at link time. |
| `clientName` | `string` | `"Elements"` | The app name Plaid Link shows. |

## Hooks

| Hook | Type | Called |
|---|---|---|
| `authorize` | `(action: BankFeedsPlaidAction) => boolean \| Promise<boolean>` | First, by every page's `load` function and every `@rpc` function, with the action that function performs. It returns `true` to allow. A hook that returns `false`, returns nothing or throws refuses. With no `authorize` hook every `load` function and every `@rpc` function throws `ForbiddenError`. The webhook route does not call it. |
| `currentUserId` | `() => string \| Promise<string>` | When a link token is made. The id is sent to Plaid as `client_user_id`. With no hook, `"owner"` is sent. |
| `linkUrls` | `() => PlaidLinkUrls \| Promise<PlaidLinkUrls>` | When the "Link a bank" button asks for a link token. `PlaidLinkUrls` is `{ webhookUrl?: string; returnUrl?: string }`: the address Plaid posts webhooks to and the address a bank's OAuth sign in returns to. The app builds each from `getAppUrl()` and its own route. An address that is left out is not sent, and with no hook neither is sent. |

The package waits for every hook, so a hook can be `async` and read the app's
database. `authorize` in `src/configure.ts` carries the build tag
`@redirect to=authorizeAsync`, and the build awaits `authorizeAsync` at each
call. `authorizeAsync` throws `ForbiddenError` unless the hook's answer is
`true`.

## Permissions

`BankFeedsPlaidAction` is an enum exported from `@elements/bank-feeds-plaid`
and `@elements/bank-feeds-plaid/models`. Each page's `load` function and each `@rpc`
function passes one member to the `authorize` hook before it reads or writes.

| Member | Allows | Functions that pass it |
|---|---|---|
| `BankFeedsPlaidAction.Read` | Seeing the linked banks, their status and the time of their last sync. | The `load` function of the `link` and `return` pages |
| `BankFeedsPlaidAction.Link` | Linking a bank through Plaid Link and unlinking a linked bank. | `newLinkToken`, `finishLink`, `unlinkItem` |
| `BankFeedsPlaidAction.Sync` | Starting a sync of a linked bank's transactions. | `syncItemNow` |

The `@rpc` functions are in `src/rpc.ts` and the `<LinkedBanks>` template calls them. The
webhook route, the sync jobs and the daily sync pass no action, because no
person's session starts them. The webhook route verifies Plaid's signature.

## Exports

All carry the `@server` build tag and are exported from
`@elements/bank-feeds-plaid`.

| Function | Does |
|---|---|
| `createLinkToken(urls: PlaidLinkUrls): string` | Calls `/link/token/create` for the `transactions` product with `daysRequested`, and with `urls.webhookUrl` and `urls.returnUrl` when each is given. The `newLinkToken` `@rpc` function passes it what the `linkUrls` hook returns. |
| `linkItem(publicToken: string, institutionName?: string): string` | Calls `/item/public_token/exchange` and `/accounts/get`, stores the Item, stores each deposit and card account with `bankFeeds.upsertAccount`, records each in `itemAccounts`, and runs the first sync. Returns the Item's row id. |
| `syncItem(id: string): SyncResult` | Reads every page of `/transactions/sync` since the stored cursor and writes the result through bank-feeds. |
| `removeItem(id: string): void` | Calls `/item/remove` and deletes the Item row. The accounts and transactions in bank-feeds are kept. When Plaid answers `ITEM_NOT_FOUND`, the Item row is deleted too. Any other error from Plaid is thrown and the row stays. |
| `listItems(): PlaidItemSummary[]` | The linked banks, without access tokens: `id`, `vendorId`, `institution`, `status`, `lastSyncedAt`, `error`. |
| `scheduleDailySync(): string` | Schedules `SyncAllItemsJob`, which schedules one `SyncItemJob` per linked bank. |
| `verifyWebhook(body: Uint8Array, header: string \| undefined, now?: Date): void` | Throws unless the `Plaid-Verification` header is Plaid's signature over the body. |
| `plaidAccountKind(type: string, subtype?: string \| null): BankAccountKind \| null` | Plaid's account type and subtype as a bank-feeds kind, or null for an account that is not stored. Throws on a word Plaid does not document. |
| `plaidAmountCents(amount: number): number` | A Plaid amount in dollars as bank-feeds cents, with the sign turned around. |

## Sync

- Plaid's `added` and `modified` transactions go to
  `bankFeeds.recordTransactions`, and `removed` transactions go to
  `bankFeeds.removeTransaction`. Each is stored with `vendor` `"plaid"` and
  Plaid's `transaction_id` as its `vendorId`.
- At Plaid a positive amount is money leaving the account. In bank-feeds a
  negative amount is money leaving the account. The sync converts each
  amount and stores the Plaid object in `raw`.
- A posted transaction that names a `pending_transaction_id` removes that
  pending transaction before the posted one is stored.
- The sync requests pages while `has_more` is true. The transactions and the
  new cursor are stored in one database transaction after the last page.
- When Plaid answers `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`, the sync
  drops the pages it has read and requests them again from the stored cursor.
- The database transaction that stores the pages locks the Item's row first
  and compares the stored cursor with the cursor the sync started from. When
  two syncs of one Item read the same pages, the second waits for the first,
  finds a different cursor and stores nothing.
- An error from Plaid while the sync reads the pages, or reads the accounts
  of a bank that opened a new account, is stored in the Item's `error` and
  thrown.

## Pages

The package has no `<html>` page. Each page is a folder under `src/pages`
with two files. `index.ts` exports the page's data type and a default
`load(req, res)` function, which returns that data. `template.ehtml` exports
one template that takes the data in its `data` attribute and draws the
content of the page. The app routes each page in its own `index.ts` and
draws the template inside its own layout.

| Page folder | Tag | Data type | Path an app routes it at | `load` checks |
|---|---|---|---|---|
| `link` | `<Link>` | `LinkData` | `/bank/plaid` | `authorize(BankFeedsPlaidAction.Read)` |
| `return` | `<Return>` | `ReturnData` | `/bank/plaid/return` | `authorize(BankFeedsPlaidAction.Read)` |

The paths in the table are examples: the app chooses each path. Each data
type has a `title` for the app's `<title>`. `<Link>` links to no other page
and takes no `links`. `<Return>` has a required `links` attribute of the
type `ReturnLinks`, with one member, `link: string`, the path of the link
page.

The `return` page is the page a bank's OAuth sign in returns to. `<Return>`
draws the linked banks with `data.returning` true, and Plaid Link opens
again on that page with the link token the link started with and the
returned address, which finishes the link. The browser then goes to
`links.link`.

The app imports `load` and the data type from
`@elements/bank-feeds-plaid/pages/<folder>` and the template from
`@elements/bank-feeds-plaid/pages/<folder>/template`. "Routes" in
"Integration" has the two files of an app page.

## Templates

`<Link>` and `<Return>` both draw `linked-banks`, which is built from
`link-button` (the "Link a bank" button) and `item-list` (the linked banks).
An app can import each on its own from
`@elements/bank-feeds-plaid/templates/<name>`. `<LinkedBanks>` takes the
page's `data` and an optional `onLinked` function, which it calls after a
bank is linked.

`<LinkedBanks>` draws its heading with `PageHeader` of `@elements/ui`, with
`data.title` as the `<h1>` and the "Link a bank" button in the header's
`actions` slot. Plaid Link draws its own frame over the page when the button
is clicked. The linked banks are in a `TableFrame`. The package has no
stylesheet.

`<PlaidLinkButton>` takes two attributes for a page that draws the button in
a header. `onError` is called with the reason a link failed, and with `""`
when the person tries again. With `showError={false}` the template draws only
the button, and the page draws the reason in its own `Alert`.

## Webhooks

The router exported from `@elements/bank-feeds-plaid/router` has one route,
`POST /webhook`, relative to the path the app mounts the router at. Plaid
posts to the `webhookUrl` the app's `linkUrls` hook returns, which is the
app's URL, that path and `/webhook`.

The route verifies the request the way Plaid documents: the
`Plaid-Verification` header is a JWT signed with ES256, the public key comes
from `/webhook_verification_key/get`, the JWT is at most five minutes old, and
its `request_body_sha256` equals the SHA-256 of the request body. A request
that fails any of these checks gets a 401. A fetched public key is used for
one hour and then fetched again, so a key Plaid has expired is refused. A
verified `SYNC_UPDATES_AVAILABLE` webhook schedules a `SyncItemJob` for the
linked bank.
