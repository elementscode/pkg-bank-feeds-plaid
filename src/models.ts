/** What a person can do with the Plaid bank links. The app's `authorize` hook is given one. */
export enum BankFeedsPlaidAction {
  /** See the linked banks, their status and the time of their last sync. */
  Read,

  /** Link a bank through Plaid Link and unlink a linked bank. */
  Link,

  /** Start a sync of a linked bank's transactions. */
  Sync,
}

export type PlaidEnvironment = "sandbox" | "production";

/**
 * The two addresses of the app that Plaid is given with a link token. The
 * app builds each from `getAppUrl()` and its own route.
 */
export interface PlaidLinkUrls {
  /**
   * The address Plaid posts webhooks to: the app's URL, the path the app
   * mounted the package's router at, and "/webhook". Left out, Plaid posts
   * no webhook for the bank.
   */
  webhookUrl?: string;

  /**
   * The address a bank's OAuth sign in returns to: the app's URL and the
   * path of its return page. It must be listed in the Plaid dashboard. Left
   * out, none is sent.
   */
  returnUrl?: string;
}

/**
 * Whether a linked bank's last call to Plaid worked. It is not stored: it is
 * read from the Item's error.
 */
export enum PlaidItemStatus {
  /** The last call worked, or no call has been made yet. */
  Ok = "ok",

  /** The last call failed, and `error` says why. */
  Error = "error",
}

/**
 * A linked bank login, which Plaid calls an Item, as the pages show it. The
 * access token is never part of it.
 */
export interface PlaidItemSummary {
  id: string;

  /** Plaid's id for the Item. */
  vendorId: string;

  /** The bank's name, read from the Item's bank-feeds accounts. Null when none of them has one. */
  institution: string | null;
  status: PlaidItemStatus;
  lastSyncedAt: Date | null;

  /** Plaid's error code and message from the last call when it failed, or null. */
  error: string | null;
}

/** What one sync of an Item did. */
export interface SyncResult {
  /** Transactions stored as new. */
  added: number;

  /** Stored transactions that changed. */
  changed: number;

  /** Transactions Plaid sent that were already stored with the same values. */
  unchanged: number;

  /** Transactions held by bank-feeds as possible duplicates of a row from another source. */
  duplicates: number;

  /** Stored transactions removed because Plaid removed them or a posted one replaced them. */
  removed: number;

  /** Pages read from /transactions/sync. */
  pages: number;

  /** Times the page set was read again after Plaid reported a change during paging. */
  restarts: number;
}

/* The link page's data, which the PlaidLinkButton template hands to onLinked. */
export type { LinkData } from "./pages/link";
