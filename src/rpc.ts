import { authorize, linkUrls } from "./configure";
import { BankFeedsPlaidAction } from "./models";
import { LinkData, linkData } from "./pages/link";
import { createLinkToken, linkItem, removeItem, syncItem } from "./services";

/*
 * finishLink, syncItemNow and unlinkItem write and then return the link
 * page's data: the linked banks, their status and the time of their last
 * sync. So each asks for its own action and for BankFeedsPlaidAction.Read
 * before it calls Plaid or writes anything, and a person who may sync and
 * may not read gets neither the sync nor the list. newLinkToken returns a
 * token and no page data.
 */

/**
 * A link token for Plaid Link in the browser. The webhook address and the
 * OAuth return address come from the app's `linkUrls` hook, on the server,
 * so the browser never names an address Plaid is given.
 *
 * @rpc
 */
export function newLinkToken(): string {
  authorize(BankFeedsPlaidAction.Link);

  return createLinkToken(linkUrls());
}

/**
 * Finishes a link with the public token Plaid Link returned, and returns
 * the link page's data with the new bank. The public token is all it takes
 * from the browser. The bank's name is the one Plaid answers for the token:
 * a vendor account takes over a stored account of the same bank, so the
 * name of the bank is never a word the browser sent.
 *
 * @rpc
 */
export function finishLink(publicToken: string): LinkData {
  authorize(BankFeedsPlaidAction.Link);
  authorize(BankFeedsPlaidAction.Read);
  linkItem(publicToken);

  return linkData();
}

/**
 * Syncs one linked bank now, and returns the link page's data.
 *
 * @rpc
 */
export function syncItemNow(id: string): LinkData {
  authorize(BankFeedsPlaidAction.Sync);
  authorize(BankFeedsPlaidAction.Read);
  syncItem(id);

  return linkData();
}

/**
 * Unlinks a bank, and returns the link page's data.
 *
 * @rpc
 */
export function unlinkItem(id: string): LinkData {
  authorize(BankFeedsPlaidAction.Link);
  authorize(BankFeedsPlaidAction.Read);
  removeItem(id);

  return linkData();
}
