import { Request } from "@elements/app";
import { authorize, plaidOptions } from "./configure";
import { BankFeedsPlaidAction, LinkViewData } from "./models";
import { listItems } from "./services";

/**
 * The data of the link page: the linked banks.
 *
 * @server
 */
export function linkData(returning: boolean = false): LinkViewData {
  return {
    path: plaidOptions().path,
    items: listItems(),
    returning,
  };
}

/**
 * The attributes of LinkView for a request to `/`.
 *
 * @server
 */
export function linkPage(req: Request): LinkViewData {
  authorize(BankFeedsPlaidAction.Read);

  return linkData();
}

/**
 * The attributes of LinkView for a request to `/return`, the page a bank's
 * OAuth sign in comes back to. The view opens Plaid Link again there to
 * finish the link.
 *
 * @server
 */
export function returnPage(req: Request): LinkViewData {
  authorize(BankFeedsPlaidAction.Read);

  return linkData(true);
}
