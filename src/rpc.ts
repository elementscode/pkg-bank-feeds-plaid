import { authorize } from "./configure";
import { BankFeedsPlaidAction, LinkViewData } from "./models";
import { linkData } from "./pages";
import { createLinkToken, linkItem, removeItem, syncItem } from "./services";

/**
 * A link token for Plaid Link in the browser.
 *
 * @rpc
 */
export function newLinkToken(): string {
  authorize(BankFeedsPlaidAction.Link);

  return createLinkToken();
}

/**
 * Finishes a link with the public token Plaid Link returned, and returns
 * the link page's data with the new bank.
 *
 * @rpc
 */
export function finishLink(publicToken: string, institutionName: string): LinkViewData {
  authorize(BankFeedsPlaidAction.Link);
  linkItem(publicToken, institutionName);

  return linkData();
}

/** @rpc */
export function syncItemNow(id: string): LinkViewData {
  authorize(BankFeedsPlaidAction.Sync);
  syncItem(id);

  return linkData();
}

/** @rpc */
export function unlinkItem(id: string): LinkViewData {
  authorize(BankFeedsPlaidAction.Link);
  removeItem(id);

  return linkData();
}
