# @elements/bank-feeds-plaid

Links bank accounts through Plaid and syncs their transactions into
`@elements/bank-feeds`. It writes accounts and transactions only through the
functions that package exports. Every call to Plaid is made with `fetch`.
Plaid Link is loaded in the browser from Plaid's script address.

## Integration

### Install

```bash Terminal
elements install @elements/bank-feeds-plaid
```

`@elements/bank-feeds` is a peer dependency. Add it to the app first, from
the "Integration" section of its README.

### Config Keys

```jsoc config.jsoc
bankFeedsPlaid: {
  clientId: env("PLAID_CLIENT_ID", ""),
  secret: env("PLAID_SECRET", ""),
},
```

The app builds and the link page opens with both values empty. The "Link a
bank" button needs both: put the client id and the sandbox secret from the
keys page of the Plaid dashboard in `config/env/development.env` as
`PLAID_CLIENT_ID` and `PLAID_SECRET`. Plaid's sandbox links test banks that
Plaid makes up. Every other key has a working default and is listed under
"Configuration".

### Setup

```ts setup/packages.ts
import config from "#config";
import * as bankFeedsPlaid from "@elements/bank-feeds-plaid";

bankFeedsPlaid.configure(config.bankFeedsPlaid, {
  authorize: () => true,
});
```

This `authorize` lets every visitor link a bank. An app with
`@elements/auth` returns `true` only for a signed-in user:
`authorize: () => auth.currentUser() !== null`.

### Routes

The link page works by itself. It lists the linked banks and has the "Link a
bank" button, and it links to no other page, so its template takes no
`links`.

```ts index.ts
import bankLink from "#app/pages/bank/link";

app.route("/bank/plaid", bankLink);
```

```ts app/pages/bank/link/index.ts
import { Request, Response } from "@elements/app";
import load from "@elements/bank-feeds-plaid/pages/link";
import html from "./template";

export default function route(req: Request, res: Response) {
  return new html({ data: load(req, res) });
}
```

```ehtml app/pages/bank/link/template.ehtml
import "#app/shared/styles/page.css";
import type { LinkData } from "@elements/bank-feeds-plaid/pages/link";
import { Link } from "@elements/bank-feeds-plaid/pages/link/template";

<html lang="en" (data: LinkData)>
  <head>
    <title>{data.title}</title>
  </head>
  <body>
    <Link {data} />
  </body>
</html>
```

A deployed app adds three lines to `index.ts`:

- `app.route("/bank/plaid/return", bankReturn)`: `pages/return`,
  `ReturnData`, `<Return {data} links={{ link: "/bank/plaid" }} />`. A bank's
  OAuth sign in returns to this page.
- `app.route("/bank/plaid/*", bankFeedsPlaidRouter)`, with
  `import { router as bankFeedsPlaidRouter } from "@elements/bank-feeds-plaid/router"`.
  Plaid posts to `/bank/plaid/webhook` without a session.
- `app.cron("every day at 5am", "plaid sync", () => bankFeedsPlaid.scheduleDailySync())`,
  which syncs every linked bank once a day, for a webhook that never arrived.

Without the webhook route and the cron line no sync starts by itself: a
linked bank syncs once when it is linked and again when a person presses
its "Sync now" button.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/bank/plaid` | Link a Bank | `link` |

### Hooks

`authorize` is the one hook an app must pass. The package connects to
`@elements/bank-feeds` with no hook: the hooks the app passed to
`bankFeeds.configure`, such as `onTransaction`, report each Plaid
transaction. A deployed app passes `linkUrls`, which gives Plaid the webhook
address and the OAuth return address, built from the two routes above:

```ts app/shared/plaid.ts
import { getAppUrl, isDeployMachine } from "@elements/app";
import type { PlaidLinkUrls } from "@elements/bank-feeds-plaid";

/** @server */
export function plaidLinkUrls(): PlaidLinkUrls {
  if (!isDeployMachine()) {
    return {};
  }

  return {
    webhookUrl: `${getAppUrl()}/bank/plaid/webhook`,
    returnUrl: `${getAppUrl()}/bank/plaid/return`,
  };
}
```

The app adds `linkUrls: plaidLinkUrls` to the `configure` call, and lists
the return address in the Plaid dashboard. On a local machine the function
returns neither address, because Plaid cannot post to the machine.

`elements scaffold show saas` describes the saas scaffold, which uses this
package in `setup/packages.ts` and `app/pages/bank/link/template.ehtml`.

## Exports

All carry the `@server` build tag and are exported from
`@elements/bank-feeds-plaid`.

| Function | Does |
|---|---|
| `createLinkToken(urls: PlaidLinkUrls): string` | Calls `/link/token/create` for the `transactions` product with `daysRequested`, and with `urls.webhookUrl` and `urls.returnUrl` when each is given. |
| `linkItem(publicToken: string, institutionName?: string): string` | Calls `/item/public_token/exchange` and `/accounts/get`, stores the Item, stores each deposit and card account with `bankFeeds.upsertAccount`, and runs the first sync. Returns the Item's row id. |
| `syncItem(id: string): SyncResult` | Reads every page of `/transactions/sync` since the stored cursor and writes the result through bank-feeds. A `SyncResult` is the counts `{ added, changed, unchanged, duplicates, removed, pages, restarts }`. |
| `removeItem(id: string): void` | Calls `/item/remove` and deletes the Item row. The accounts and transactions in bank-feeds are kept. When Plaid answers `ITEM_NOT_FOUND`, the Item row is deleted too. Any other error from Plaid is thrown and the row stays. |
| `listItems(): PlaidItemSummary[]` | The linked banks, without access tokens: `id`, `vendorId`, `institution`, `status`, `lastSyncedAt`, `error`. |
| `scheduleDailySync(): string` | Schedules `SyncAllItemsJob`, which schedules one `SyncItemJob` per linked bank. |
| `verifyWebhook(body: Uint8Array, header: string \| undefined, now?: Date): void` | Throws unless the `Plaid-Verification` header is Plaid's signature over the body. |
| `plaidAccountKind(type: string, subtype?: string \| null): BankAccountKind \| null` | Plaid's account type and subtype as a bank-feeds kind, or null for an account that is not stored. |
| `plaidAmountCents(amount: number): number` | A Plaid amount in dollars as bank-feeds cents, with the sign turned around. |

A sync does this:

- Plaid's `added` and `modified` transactions go to
  `bankFeeds.recordTransactions`, and `removed` transactions go to
  `bankFeeds.removeTransaction`. Each is stored with `vendor` `"plaid"` and
  Plaid's `transaction_id` as its `vendorId`.
- At Plaid a positive amount is money leaving the account. In bank-feeds a
  negative amount is money leaving the account. The sync converts each
  amount and stores the Plaid object in `raw`.
- A posted transaction that names a `pending_transaction_id` removes that
  pending transaction before the posted one is stored.
- The transactions and the new cursor are stored in one database transaction
  after the last page.
- When Plaid answers `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`, the sync
  drops the pages it has read and requests them again from the stored cursor.
- When two syncs of one Item read the same pages, the second waits for the
  first, finds a different cursor and stores nothing.
- An error from Plaid during a sync is stored in the Item's `error` and
  thrown.

## Hooks

The package awaits every hook.

| Hook | Type | Called |
|---|---|---|
| `authorize` | `(action: BankFeedsPlaidAction) => boolean \| Promise<boolean>` | First, by every page's `load` function and every `@rpc` function. Only `true` allows the action. With no hook every one of them throws `ForbiddenError`. The webhook route does not call it. |
| `currentUserId` | `() => string \| Promise<string>` | When a link token is made. The id is sent to Plaid as `client_user_id`. With no hook, `"owner"` is sent. |
| `linkUrls` | `() => PlaidLinkUrls \| Promise<PlaidLinkUrls>` | When the "Link a bank" button asks for a link token. `PlaidLinkUrls` is `{ webhookUrl?: string; returnUrl?: string }`. An address that is left out is not sent, and with no hook neither is sent. |

## Pages

| Page folder | Tag | Data type | Links type and members |
|---|---|---|---|
| `link` | `<Link>` | `LinkData` | none |
| `return` | `<Return>` | `ReturnData` | `ReturnLinks`: `link: string`, the link page |

- `<Return>` opens Plaid Link again with the link token the link started
  with and the returned address, which finishes the link. The browser then
  goes to `links.link`. The return page has no menu entry.
- Both pages draw `data.title` as their `<h1>`, so an app that names the page
  in its menu sets `title` to that name.
- An app can import the templates the pages are built from, from
  `@elements/bank-feeds-plaid/templates/<name>`: `linked-banks`,
  `link-button` and `item-list`. `<LinkedBanks>` takes the page's `data` and
  an optional `onLinked` function. `<PlaidLinkButton>` takes `onError`, which
  is called with the reason a link failed, and `showError={false}`, which
  draws only the button.

## Configuration

`configure(opts?: BankFeedsPlaidOptions, hooks?: BankFeedsPlaidHooks): void`.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `clientId` | `string` | `""` | The Plaid client id. A call to Plaid throws an `Error` that names the option while it is empty. |
| `secret` | `string` | `""` | The Plaid secret for the environment. A call to Plaid throws while it is empty. |
| `environment` | `"sandbox" \| "production"` | `"sandbox"` | Calls go to `https://<environment>.plaid.com`. `configure` throws on any other value. |
| `daysRequested` | `number` | `730` | Days of history asked for when a bank is linked. |
| `clientName` | `string` | `"Elements"` | The app name Plaid Link shows. |

Production sets `environment: env("PLAID_ENV", "sandbox")` with
`PLAID_ENV=production` and the production secret. `config.jsoc` types a key
read with `env()` as a string, so an app with that key passes
`config.bankFeedsPlaid as BankFeedsPlaidOptions`.

## Webhooks

The router exported from `@elements/bank-feeds-plaid/router` has one route,
`POST /webhook`, relative to the path the app mounts the router at.

The route verifies the request the way Plaid documents: the
`Plaid-Verification` header is a JWT signed with ES256, the public key comes
from `/webhook_verification_key/get`, the JWT is at most five minutes old, and
its `request_body_sha256` equals the SHA-256 of the request body. A request
that fails any of these checks gets a 401. A fetched public key is used for
one hour and then fetched again. A verified `SYNC_UPDATES_AVAILABLE` webhook
schedules a `SyncItemJob` for the linked bank.

## Permissions

| `BankFeedsPlaidAction` | Allows | Functions that pass it |
|---|---|---|
| `Read` | Seeing the linked banks, their status and the time of their last sync. | The `load` function of the `link` and `return` pages |
| `Link` | Linking a bank through Plaid Link and unlinking a linked bank. | `newLinkToken`, `finishLink`, `unlinkItem` |
| `Sync` | Starting a sync of a linked bank's transactions. | `syncItemNow` |

The `@rpc` functions are in `src/rpc.ts`. The webhook route, the sync jobs
and the daily sync pass no action, because no person's session starts them.

## Tables

In the Postgres schema `bankFeedsPlaid`. Every table has `id`, `createdAt`
and `updatedAt`.

| Table | Columns |
|---|---|
| `items` | One row per linked bank login, which Plaid calls an Item: `vendorId` (Plaid's id for the Item, unique), `accessToken`, `cursor` (null before the first sync), `lastSyncedAt` (null before the first sync), `error` (null when the last call worked). |
| `itemAccounts` | The bank-feeds accounts an Item feeds: `itemId` (deleted with its Item), `accountId` (the id of a row of `bankFeeds.accounts`, a plain `uuid` with no foreign key, unique). |

- An Item's status is not stored: `PlaidItemStatus.Ok` when `error` is null,
  and `PlaidItemStatus.Error` when it is not.
- The bank's name is `institution` on the bank-feeds account, and Plaid's id
  for an account is `vendorId` on the bank-feeds account, with `vendor`
  `"plaid"`.
- The access token is never logged and never sent to the browser.

## Enums

The package has no Postgres enum. `plaidAccountKind` reads Plaid's `type` and
`subtype` of an account into bank-feeds' `BankAccountKind`, and throws on a
type or subtype that is not in the table:

| Plaid `type` | Plaid `subtype` | Stored as |
|---|---|---|
| `depository` | `checking`, `paypal`, `prepaid`, `cash management`, `ebt`, or none | `BankAccountKind.Checking` |
| `depository` | `savings`, `hsa`, `cd`, `money market` | `BankAccountKind.Savings` |
| `credit` | `credit card`, `paypal`, or none | `BankAccountKind.Card` |
| `loan`, `investment`, `brokerage`, `other` | any | Not stored. |
