import { Request, Response } from "@elements/app";
import { authorize } from "../../configure";
import { BankFeedsPlaidAction } from "../../models";
import { LinkData, linkData } from "../link";

/** The links of the return page, which the app passes to its template. */
export interface ReturnLinks {
  /** The link page. The browser goes there when the link is finished. */
  link: string;
}

/** What the return page draws: the link page's data, with `returning` true. */
export type ReturnData = LinkData;

/**
 * Loads the page a bank's OAuth sign in comes back to. The template opens
 * Plaid Link again there to finish the link. It has a route's signature,
 * so it can call redirect(), throw a not-found error, or set a status,
 * cookie or header.
 *
 * @server
 */
export default function load(req: Request, res: Response): ReturnData {
  authorize(BankFeedsPlaidAction.Read);

  return linkData(true);
}
