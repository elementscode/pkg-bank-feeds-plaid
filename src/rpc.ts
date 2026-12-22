import { authorize } from "./configure";
import { BankFeedsPlaidAction } from "./models";
import { LinkData, linkData } from "./pages/link";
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
export function finishLink(publicToken: string, institutionName: string): LinkData {
  authorize(BankFeedsPlaidAction.Link);
  linkItem(publicToken, institutionName);

  return linkData();
}

/** @rpc */
export function syncItemNow(id: string): LinkData {
  authorize(BankFeedsPlaidAction.Sync);
  syncItem(id);

  return linkData();
}

/** @rpc */
export function unlinkItem(id: string): LinkData {
  authorize(BankFeedsPlaidAction.Link);
  removeItem(id);

  return linkData();
}
