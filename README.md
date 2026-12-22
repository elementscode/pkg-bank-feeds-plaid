# @elements/bank-feeds-plaid

Links bank accounts through Plaid and syncs their transactions into
`@elements/bank-feeds`. It peer-depends on `@elements/bank-feeds` and writes
accounts and transactions only through the functions that package exports.
Every call to Plaid is made with `fetch`. Plaid Link is loaded in the browser
from Plaid's script address.

## Tables

In the Postgres schema `bankFeedsPlaid`.

| Table | Holds |
|---|---|
| `items` | One row per linked bank login, which Plaid calls an Item: itemId, accessToken, institutionId, institution, cursor, status (`ok` or `error`), lastSyncedAt, error. |

The access token is never logged and never sent to the browser.

## Configure

```ts
configure(opts?: BankFeedsPlaidOptions, hooks?: BankFeedsPlaidHooks): void
```

| Option | Type | Default | Meaning |
|---|---|---|---|
| `clientId` | `string` | required | The Plaid client id. |
| `secret` | `string` | required | The Plaid secret for the environment. |
| `environment` | `"sandbox" \| "production"` | required | Calls go to `https://<environment>.plaid.com`. |
| `path` | `string` | `"/bank/plaid"` | The path the app mounts the router at. |
| `appUrl` | `string` | none | The app's public address. The webhook address is made from it. |
| `webhookUrl` | `string` | `appUrl` + `path` + `/webhook` | The address Plaid posts webhooks to. |
| `redirectUri` | `string` | none | The address a bank's OAuth sign in returns to, `appUrl` + `path` + `/return`. It must be listed in the Plaid dashboard. It is sent to Plaid only when set. |
| `daysRequested` | `number` | `730` | Days of history asked for at link time. |
| `clientName` | `string` | `"Elements"` | The app name Plaid Link shows. |

| Hook | Type | Called |
|---|---|---|
| `authorize` | `(action: BankFeedsPlaidAction) => unknown` | First, by every page function and every `@rpc` function, with the action that function performs. It throws to refuse. With no `authorize` hook every page function and every `@rpc` function throws `ForbiddenError`. The webhook route does not call it. |
| `currentUserId` | `() => string \| Promise<string>` | When a link token is made. The id is sent to Plaid as `client_user_id`. With no hook, `"owner"` is sent. |

## Actions

`BankFeedsPlaidAction` is an enum exported from `@elements/bank-feeds-plaid`
and `@elements/bank-feeds-plaid/models`. Each page function and each `@rpc`
function passes one member to the `authorize` hook before it reads or writes.

| Member | Allows | Functions that pass it |
|---|---|---|
| `BankFeedsPlaidAction.Read` | Seeing the linked banks, their status and the time of their last sync. | `linkPage`, `returnPage` |
| `BankFeedsPlaidAction.Link` | Linking a bank through Plaid Link and unlinking a linked bank. | `newLinkToken`, `finishLink`, `unlinkItem` |
| `BankFeedsPlaidAction.Sync` | Starting a sync of a linked bank's transactions. | `syncItemNow` |

The `@rpc` functions are in `src/rpc.ts` and `LinkView` calls them. The
webhook route, the sync jobs and the daily sync pass no action, because no
person's session starts them. The webhook route verifies Plaid's signature.

## Functions

All carry the `@server` build tag and are exported from
`@elements/bank-feeds-plaid`.

| Function | Does |
|---|---|
| `createLinkToken(): string` | Calls `/link/token/create` for the `transactions` product with `daysRequested`, the webhook address and the redirect address. |
| `linkItem(publicToken: string, institutionName?: string): string` | Calls `/item/public_token/exchange` and `/accounts/get`, stores the Item, stores each deposit and card account with `bankFeeds.upsertAccount`, and runs the first sync. Returns the Item's row id. |
| `syncItem(id: string): SyncResult` | Reads every page of `/transactions/sync` since the stored cursor and writes the result through bank-feeds. |
| `syncAllItems(): Record<string, SyncResult \| null>` | Syncs every linked bank. |
| `removeItem(id: string): void` | Calls `/item/remove` and deletes the Item row. The accounts and transactions in bank-feeds are kept. |
| `listItems(): PlaidItemSummary[]` | The linked banks, without access tokens. |
| `scheduleDailySync(): string` | Schedules `SyncAllItemsJob`, which schedules one `SyncItemJob` per linked bank. |
| `verifyWebhook(body: Uint8Array, header: string \| undefined, now?: Date): void` | Throws unless the `Plaid-Verification` header is Plaid's signature over the body. |
| `plaidAmountCents(amount: number): number` | A Plaid amount in dollars as bank-feeds cents, with the sign turned around. |

## Sync

- Plaid's `added` and `modified` transactions go to
  `bankFeeds.recordTransactions`, and `removed` transactions go to
  `bankFeeds.removeTransaction`.
- At Plaid a positive amount is money leaving the account. In bank-feeds a
  negative amount is money leaving the account. The sync converts each
  amount and stores the Plaid object in `raw`.
- A posted transaction that names a `pending_transaction_id` removes that
  pending transaction before the posted one is stored.
- The sync requests pages while `has_more` is true. The transactions and the
  new cursor are stored in one database transaction after the last page.
- When Plaid answers `TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`, the sync
  drops the pages it has read and requests them again from the stored cursor.

## Webhook

`POST <path>/webhook` verifies the request the way Plaid documents: the
`Plaid-Verification` header is a JWT signed with ES256, the public key comes
from `/webhook_verification_key/get`, the JWT is at most five minutes old, and
its `request_body_sha256` equals the SHA-256 of the request body. A request
that fails any of these checks gets a 401. A verified
`SYNC_UPDATES_AVAILABLE` webhook schedules a `SyncItemJob` for the linked
bank.

## Pages

| Route | View | Import | Page function |
|---|---|---|---|
| `/` | `LinkView` | `@elements/bank-feeds-plaid/templates/link-view` | `linkPage(req): LinkViewData` |
| `/return` | `LinkView` | `@elements/bank-feeds-plaid/templates/link-view` | `returnPage(req): LinkViewData` |
| `POST /webhook` | none | none | none |

`/return` is the page a bank's OAuth sign in returns to. The View opens Plaid
Link again on that page with the link token the link started with and the
returned address, which finishes the link.

`LinkView` is built from `link-button` (the "Link a bank" button) and
`item-list` (the linked banks), which an app can import on their own from
`@elements/bank-feeds-plaid/templates/<name>`.

## The app's config.jsoc and index.ts

The `configure` call goes in the app's `setup/packages.ts`, which every process runs: the web server, the job
worker and tests. The routes go in `index.ts`.

```jsoc
bankFeedsPlaid: {
  clientId: env!("PLAID_CLIENT_ID"),
  secret: env!("PLAID_SECRET"),
  environment: env("PLAID_ENV", "sandbox"),
  appUrl: env("APP_URL", ""),
},
```

```ts
import * as bankFeedsPlaid from "@elements/bank-feeds-plaid";
import { router as bankFeedsPlaidRouter } from "@elements/bank-feeds-plaid/router";

bankFeedsPlaid.configure(config.bankFeedsPlaid, {
  authorize: (action) => {
    switch (action) {
      case bankFeedsPlaid.BankFeedsPlaidAction.Read:
      case bankFeedsPlaid.BankFeedsPlaidAction.Sync:
        requireUser();
        break;

      case bankFeedsPlaid.BankFeedsPlaidAction.Link:
        requireRole("owner");
        break;
    }
  },
});

// Before the bank-feeds router, because "/bank/*" also matches "/bank/plaid".
app.route("/bank/plaid/*", bankFeedsPlaidRouter);
app.route("/bank/*", bankFeedsRouter);

app.cron("every day at 5am", "plaid sync", () => bankFeedsPlaid.scheduleDailySync());
```

`requireUser` and `requireRole` are the app's own functions. A hook that takes
no argument, `authorize: () => requireUser()`, decides every action the same
way.

The options have precise types. A value from `config.jsoc` is typed as a
plain string, so the app casts at the call, and `configure` checks the value
when the app starts:

```ts
import type { BankFeedsPlaidOptions } from "@elements/bank-feeds-plaid";

bankFeedsPlaid.configure(config.bankFeedsPlaid as BankFeedsPlaidOptions, { ... });
```
