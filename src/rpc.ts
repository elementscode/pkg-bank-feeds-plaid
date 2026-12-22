import { authorize } from "./configure";
import { LinkViewData } from "./models";
import { linkData } from "./pages";
import { createLinkToken, linkItem, removeItem, syncItem } from "./services";

/**
 * A link token for Plaid Link in the browser.
 *
 * @rpc
 */
export function newLinkToken(): string {
  authorize();

  return createLinkToken();
}

/**
 * Finishes a link with the public token Plaid Link returned, and returns
 * the link page's data with the new bank.
 *
 * @rpc
 */
export function finishLink(publicToken: string, institutionName: string): LinkViewData {
  authorize();
  linkItem(publicToken, institutionName);

  return linkData();
}

/** @rpc */
export function syncItemNow(id: string): LinkViewData {
  authorize();
  syncItem(id);

  return linkData();
}

/** @rpc */
export function unlinkItem(id: string): LinkViewData {
  authorize();
  removeItem(id);

  return linkData();
}
