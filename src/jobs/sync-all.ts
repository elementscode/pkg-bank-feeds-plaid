import { Job } from "@elements/app";
import { listItems } from "../services";
import { SyncItemJob } from "./sync-item";

/**
 * Schedules a sync of every linked bank, one job per bank. An app runs it
 * once a day, so a webhook that never arrived costs a day at most.
 */
export class SyncAllItemsJob extends Job {
  run() {
    for (const item of listItems()) {
      new SyncItemJob({ itemId: item.id }).schedule();
    }
  }
}

/**
 * Schedules the daily sync. An app calls it from a cron entry:
 *
 *   app.cron("every day at 5am", "plaid sync", () => bankFeedsPlaid.scheduleDailySync());
 *
 * @server
 */
export function scheduleDailySync(): string {
  return new SyncAllItemsJob().schedule();
}
