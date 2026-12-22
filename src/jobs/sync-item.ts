import { Job } from "@elements/app";
import { syncItem } from "../services";

export interface SyncItemJobFields {
  /** The linked bank's id in bankFeedsPlaid.items. */
  itemId: string;
}

/**
 * Syncs one linked bank. Scheduled when Plaid's SYNC_UPDATES_AVAILABLE
 * webhook arrives and by the daily job. A sync that fails leaves the
 * cursor where it was, so the retry reads the same pages again.
 */
export class SyncItemJob extends Job<SyncItemJobFields> {
  static timeoutMs = 10 * 60_000;

  run() {
    syncItem(this.fields.itemId);
  }
}
