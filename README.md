# @elements/bank-feeds-plaid

Links bank accounts through Plaid and syncs their transactions into
`@elements/bank-feeds`, through the functions that package exports. The
hooks the app passed to `bankFeeds.configure`, such as `onTransaction`,
report each Plaid transaction.

Its page: https://elements.dev/packages/@elements/bank-feeds-plaid

## Integration

### Install

```bash Terminal
elements install @elements/bank-feeds-plaid
```

`@elements/bank-feeds` is a peer dependency. Add it to the app first.

### Config Keys

```jsoc config.jsoc
bankFeedsPlaid: {
  clientId: env("PLAID_CLIENT_ID", ""),
  secret: env("PLAID_SECRET", ""),
},
```

The app builds and the link page opens with both values empty. The "Link a
bank" button needs the client id and the sandbox secret from the Plaid
dashboard, as `PLAID_CLIENT_ID` and `PLAID_SECRET`. On your own machine, set
them in the shell that runs `elements start`. For a deploy, set
`PLAID_CLIENT_ID` and `PLAID_SECRET` in `config/env/production.env`.
Configuration has the other keys.

### Setup

```ts setup/packages.ts
import config from "#config";
import * as auth from "@elements/auth";
import * as bankFeedsPlaid from "@elements/bank-feeds-plaid";
import { BankFeedsPlaidAction } from "@elements/bank-feeds-plaid/models";

bankFeedsPlaid.configure(config.bankFeedsPlaid, {
  authorize: (action) => {
    switch (action) {
      case BankFeedsPlaidAction.Read:
      case BankFeedsPlaidAction.Link:
      case BankFeedsPlaidAction.Sync:
        auth.requireRoles(["finance"]);

        return true;

      default:
        return false;
    }
  },
});
```

`authorize` is required. This one needs `@elements/auth`. It allows each
action to a signed-in user who holds the `finance` role, and
`auth.requireRoles` reads the user's roles from the database on every call.

### Routes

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
import "./style.css";
import type { LinkData } from "@elements/bank-feeds-plaid/pages/link";
import { Link } from "@elements/bank-feeds-plaid/pages/link/template";

<html lang="en" (data: LinkData)>
  <head><title>{data.title}</title></head>
  <body>
    <Link {data} />
  </body>
</html>
```

```css app/pages/bank/link/style.css
@import "#app/shared/styles/page.css";
```

`<Link>` takes no `links`. With this one route a linked bank syncs once when
it is linked and again when a person presses "Sync now". A deployed app adds
three lines to `index.ts`:

- `app.route("/bank/plaid/return", bankReturn)`: `pages/return`,
  `ReturnData`, `<Return {data} links={{ link: "/bank/plaid" }} />`. A bank's
  OAuth sign in returns to this page.
- `app.route("/bank/plaid/*", bankFeedsPlaidRouter)`, with
  `import { router as bankFeedsPlaidRouter } from "@elements/bank-feeds-plaid/router"`.
  Plaid posts to `/bank/plaid/webhook` without a session.
- `app.cron("every day at 5am", "plaid sync", () => bankFeedsPlaid.scheduleDailySync())`,
  which syncs every linked bank once a day.

### Menu

| Path | Label | Icon |
|---|---|---|
| `/bank/plaid` | Link a Bank | `link` |

### Hooks

A deployed app passes `linkUrls: plaidLinkUrls`, which gives Plaid the
webhook address and the OAuth return address, and lists the return address
in the Plaid dashboard. Plaid cannot post to a local machine.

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

The other optional hook is `currentUserId`: see Hooks.
`elements scaffold show saas` describes an app with
`@elements/bank-feeds-plaid`.

## Exports

Each function has the `@server` build tag and is imported from
`@elements/bank-feeds-plaid`.

| Function | Result |
|---|---|
| `createLinkToken(urls: PlaidLinkUrls): string` | A Plaid link token for the `transactions` product with `daysRequested`, and with each address of `urls` that is given. |
| `linkItem(publicToken): string` | Exchanges the public token, stores the Item under the bank's name as Plaid gives it, stores each deposit and card account with `bankFeeds.upsertAccount`, and runs the first sync. Returns the Item's row id. |
| `syncItem(id): SyncResult` | Reads every page of `/transactions/sync` since the stored cursor and writes the result through `@elements/bank-feeds`. Returns the counts `{ added, changed, unchanged, duplicates, removed, pages, restarts }`. An error from Plaid is stored in the Item's `error` and thrown. |
| `removeItem(id): void` | Calls `/item/remove` and deletes the Item row. The accounts and transactions in `@elements/bank-feeds` are kept. Any error from Plaid except `ITEM_NOT_FOUND` is thrown and the row stays. |
| `listItems(): PlaidItemSummary[]` | The linked banks, without access tokens: `id`, `vendorId`, `institution`, `status`, `lastSyncedAt`, `error`. |
| `scheduleDailySync(): string` | Schedules `SyncAllItemsJob`, which schedules one `SyncItemJob` for each linked bank. |
| `verifyWebhook(body: Uint8Array, header: string \| undefined, now?: Date): void` | Throws unless the `Plaid-Verification` header is Plaid's signature over the body. |
| `plaidAccountKind(type, subtype?): BankAccountKind \| null` | Plaid's account type and subtype as a `BankAccountKind`, or null for an account that is not stored. |
| `plaidAmountCents(amount: number): number` | A Plaid amount in dollars as cents, with the sign turned around: at Plaid a positive amount is money leaving the account. |

A sync stores each transaction with `vendor` `"plaid"`, Plaid's
`transaction_id` as its `vendorId` and the Plaid object in `raw`. A posted
transaction replaces its pending transaction. The transactions and the new
cursor are stored in one database transaction. The package also exports
`PlaidError`, `SyncItemJob` and `SyncAllItemsJob`.

## Hooks

The package awaits every hook.

| Hook | Type | Called |
|---|---|---|
| `authorize` | `(action: BankFeedsPlaidAction) => boolean \| Promise<boolean>` | By every page's `load` and every `@rpc` function. Only `true` allows the action. With no hook each throws `ForbiddenError`. With nobody signed in each throws `AuthError` (401) and the hook is not called. The webhook route does not call it. |
| `currentUserId` | `() => string \| Promise<string>` | When a link token is made. The id is sent to Plaid as `client_user_id`. With no hook, `"owner"` is sent. |
| `linkUrls` | `() => PlaidLinkUrls \| Promise<PlaidLinkUrls>` | When the "Link a bank" button asks for a link token. `PlaidLinkUrls` is `{ webhookUrl?: string; returnUrl?: string }`. An address that is left out is not sent. |

## Pages

| Import | Tag | Data | `links` |
|---|---|---|---|
| `@elements/bank-feeds-plaid/pages/link` | `<Link>` | `LinkData` | none |
| `@elements/bank-feeds-plaid/pages/return` | `<Return>` | `ReturnData` | `link: string` |

`<Return>` finishes the link and sends the browser to `links.link`.
`@elements/bank-feeds-plaid/templates/<name>` exports `linked-banks`,
`link-button` and `item-list`. `<LinkedBanks>` takes the page's `data` and
an optional `onLinked` function. `<PlaidLinkButton>` takes `onError`, called
with the reason a link failed, and `showError={false}`.

## Configuration

`configure(opts?: BankFeedsPlaidOptions, hooks?: BankFeedsPlaidHooks): void`.

| Option | Type | Default | Meaning |
|---|---|---|---|
| `clientId` | `string` | `""` | The Plaid client id. |
| `secret` | `string` | `""` | The Plaid secret of the environment. A call to Plaid throws while either is empty. |
| `environment` | `"sandbox" \| "production"` | `"sandbox"` | Calls go to `https://<environment>.plaid.com`. `configure` throws on any other value. |
| `daysRequested` | `number` | `730` | Days of history asked for when a bank is linked. |
| `clientName` | `string` | `"Elements"` | The app name Plaid Link shows. |

Production sets `environment: env("PLAID_ENV", "sandbox")` with
`PLAID_ENV=production` and the production secret. `config.jsoc` types a key
read with `env()` as a string, so an app with that key passes
`config.bankFeedsPlaid as BankFeedsPlaidOptions`.

## Webhooks

The router has one route, `POST /webhook`, relative to the path the app
mounts it at. `linkUrls` sends Plaid the address with each link token. The
route answers 401 to a request whose `Plaid-Verification` header does not
verify. The header names the key that signed it, and the route asks Plaid
for a key it has not seen. It remembers the last 100 key ids Plaid answered
it does not have, and answers 401 to each of them with no request to Plaid.
A verified `SYNC_UPDATES_AVAILABLE` webhook schedules a `SyncItemJob` for
the linked bank.

## Permissions

| `BankFeedsPlaidAction` | Asked by |
|---|---|
| `Read` | The `load` of the `link` and `return` pages, and `finishLink`, `syncItemNow` and `unlinkItem` with their own action, because each returns the link page's data |
| `Link` | `newLinkToken`, `finishLink`, `unlinkItem` |
| `Sync` | `syncItemNow` |

The webhook route, the sync jobs and the daily sync ask no action.

## Tables

Schema `bankFeedsPlaid`. Every table also has `id`, `createdAt` and
`updatedAt`.

| Table | Columns |
|---|---|
| `items` | One row for each linked bank login, which Plaid calls an Item: `vendorId` (Plaid's id, unique), `accessToken`, `cursor`, `lastSyncedAt`, `error` (null when the last call worked). |
| `itemAccounts` | `itemId` (deleted with its Item), `accountId` (a row of `bankFeeds.accounts`, no foreign key, unique). |

An Item's status is `PlaidItemStatus.Ok` when `error` is null and
`PlaidItemStatus.Error` when it is not. The access token is never sent to
the browser.

## Enums

The package has no Postgres enum. `plaidAccountKind` throws on a type or
subtype that is not in this table:

| Plaid `type` | Plaid `subtype` | Stored as |
|---|---|---|
| `depository` | `checking`, `paypal`, `prepaid`, `cash management`, `ebt`, or none | `BankAccountKind.Checking` |
| `depository` | `savings`, `hsa`, `cd`, `money market` | `BankAccountKind.Savings` |
| `credit` | `credit card`, `paypal`, or none | `BankAccountKind.Card` |
| `loan`, `investment`, `brokerage`, `other` | any | Not stored. |
