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

export type PlaidItemStatus = "ok" | "error";

/**
 * A linked bank login, which Plaid calls an Item, as the pages show it. The
 * access token is never part of it.
 */
export interface PlaidItemSummary {
  id: string;

  /** Plaid's id for the Item. */
  itemId: string;
  institution: string;
  status: PlaidItemStatus;
  lastSyncedAt: Date | null;

  /** Plaid's error code and message from the last failed call, or "". */
  error: string;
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

/** The attributes of LinkView, returned by linkPage and returnPage. */
export interface LinkViewData {
  path: string;
  items: PlaidItemSummary[];

  /** True on the page Plaid returns to after a bank's OAuth sign in. */
  returning: boolean;
}

/** The day of a timestamp, "2026-12-14", in UTC, so the server and the browser print the same text. */
export function formatDay(at: Date | null): string {
  return at ? new Date(at).toISOString().slice(0, 10) : "";
}
