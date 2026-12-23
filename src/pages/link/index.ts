import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { BankFeedsPlaidAction, PlaidItemSummary } from "../../models";
import { listItems } from "../../services";

/** What the link page draws. */
export interface LinkData {
  /** The page's title, for the app's <title>. */
  title: string;
  items: PlaidItemSummary[];

  /** True on the page Plaid returns to after a bank's OAuth sign in. */
  returning: boolean;
}

/**
 * The data of the link page: the linked banks. The page's rpc functions
 * return it after a write.
 *
 * @server
 */
export function linkData(returning: boolean = false): LinkData {
  return {
    title: returning ? "Finishing the link" : "Linked banks",
    items: listItems(),
    returning,
  };
}

/**
 * Loads the link page. It has a route's signature, so it can call
 * redirect(), throw a not-found error, or set a status, cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): LinkData {
  authorize(BankFeedsPlaidAction.Read);

  return linkData();
}
