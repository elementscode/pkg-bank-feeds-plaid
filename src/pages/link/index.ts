import { Request, Response } from "@elements/app";
import { authorize, plaidOptions } from "../../configure";
import { BankFeedsPlaidAction, PlaidItemSummary } from "../../models";
import { listItems } from "../../services";

/** What the link page draws. */
export interface LinkData {
  /** The page's title, for the app's <title>. */
  title: string;

  /** Where the app routes the link page. The return page goes back to it after a link. */
  path: string;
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
    path: plaidOptions().path,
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
