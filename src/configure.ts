import { AuthError, ForbiddenError, session } from "@elements/app";
import { BankFeedsPlaidAction, PlaidEnvironment, PlaidLinkUrls } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.bankFeedsPlaid`.
 */
export interface BankFeedsPlaidOptions {
  /** The Plaid client id. */
  clientId: string;

  /** The Plaid secret for the environment. It is never logged. */
  secret: string;

  /** Which Plaid the keys belong to: "sandbox" when left out. `configure` throws on any other value. */
  environment?: PlaidEnvironment;

  /** Days of history asked for when a bank is linked. It cannot be raised later without linking again. */
  daysRequested?: number;

  /** The name Plaid Link shows for the app. */
  clientName?: string;
}

/**
 * Functions the app passes. A plain verb is a function the app supplies.
 */
export interface BankFeedsPlaidHooks {
  /**
   * Decides whether the current session may take the action. It returns
   * `true` to allow. Any other answer refuses, and so does a throw. Every
   * page and every `@rpc` function of the package calls it first with the
   * action the function performs. With no `authorize` passed, they refuse.
   * The webhook route does not call it: it checks Plaid's signature.
   */
  authorize?: (action: BankFeedsPlaidAction) => boolean | Promise<boolean>;

  /** A stable id for the current user, sent to Plaid as `client_user_id`. Left out, "owner" is sent. */
  currentUserId?: () => string | Promise<string>;

  /**
   * The two addresses Plaid is given when the "Link a bank" button asks for
   * a link token: where Plaid posts webhooks, and where a bank's OAuth sign
   * in returns to. The app builds each from `getAppUrl()` and its own
   * route, because only the app knows where it mounted the router and
   * routed the return page. Left out, neither address is sent.
   */
  linkUrls?: () => PlaidLinkUrls | Promise<PlaidLinkUrls>;
}

export interface ResolvedOptions {
  clientId: string;
  secret: string;
  environment: PlaidEnvironment;
  daysRequested: number;
  clientName: string;
}

const DEFAULTS: ResolvedOptions = {
  clientId: "",
  secret: "",
  environment: "sandbox",
  daysRequested: 730,
  clientName: "Elements",
};

let options: ResolvedOptions = DEFAULTS;

let hooks: BankFeedsPlaidHooks = {};

/**
 * Sets the options and hooks. Call it in the app's setup/packages.ts, which the web
 * server, the job worker and tests all run.
 *
 * @server
 */
export function configure(opts?: BankFeedsPlaidOptions, fns?: BankFeedsPlaidHooks): void {
  const environment = opts?.environment ?? DEFAULTS.environment;

  if (environment !== "sandbox" && environment !== "production") {
    throw new Error(`@elements/bank-feeds-plaid: the environment option is "sandbox" or "production", not "${environment}".`);
  }

  options = { ...DEFAULTS, ...opts, environment };
  hooks = { ...fns };
}

/** @server */
export function plaidOptions(): ResolvedOptions {
  return options;
}

/**
 * Throws a ForbiddenError unless the app's `authorize` hook returns `true`
 * for the action. No hook, `false`, no return value and any other value all
 * refuse, and an error the hook throws passes through unchanged. The hook's
 * answer is waited for, so a hook that reads the user's roles from the
 * database refuses before anything is loaded or written. The build sends
 * each call to authorizeAsync and awaits it.
 *
 * @server
 * @redirect to=authorizeAsync
 */
export function authorize(action: BankFeedsPlaidAction): void {
  throw new Error("@elements/bank-feeds-plaid: authorize() is called through authorizeAsync().");
}

/*
 * The actions a person who is not signed in may ask the app's hook for. The
 * package has none: every page and every `@rpc` function reads or changes
 * the business's linked banks, so each one needs a signed-in user. The
 * webhook route has no user and calls no authorize: it checks Plaid's
 * signature.
 */
const PUBLIC_ACTIONS: BankFeedsPlaidAction[] = [];

/**
 * With nobody signed in, an action that is not in PUBLIC_ACTIONS is refused
 * here with an AuthError, status 401, before the app's hook is called, so a
 * hook that answers `true` for every caller still allows nothing to a
 * visitor, and an app that sends a 401 to its sign-in page still does.
 *
 * @server
 */
export async function authorizeAsync(action: BankFeedsPlaidAction): Promise<void> {
  if (!session.isLoggedIn() && !PUBLIC_ACTIONS.includes(action)) {
    throw new AuthError();
  }

  if (!hooks.authorize) {
    throw new ForbiddenError(
      "@elements/bank-feeds-plaid: pass an authorize function to bankFeedsPlaid.configure().",
    );
  }

  if ((await hooks.authorize(action)) !== true) {
    throw new ForbiddenError();
  }
}

/**
 * The id sent to Plaid as `client_user_id`: what the app's `currentUserId`
 * hook returns, or "owner" when the app passed no hook. The build sends
 * each call to clientUserIdAsync and awaits it.
 *
 * @server
 * @redirect to=clientUserIdAsync
 */
export function clientUserId(): string {
  throw new Error("@elements/bank-feeds-plaid: clientUserId() is called through clientUserIdAsync().");
}

/** @server */
export async function clientUserIdAsync(): Promise<string> {
  if (!hooks.currentUserId) {
    return "owner";
  }

  return await hooks.currentUserId();
}

/**
 * The webhook address and the OAuth return address from the app's
 * `linkUrls` hook, or neither when the app passed no hook. The build sends
 * each call to linkUrlsAsync and awaits it.
 *
 * @server
 * @redirect to=linkUrlsAsync
 */
export function linkUrls(): PlaidLinkUrls {
  throw new Error("@elements/bank-feeds-plaid: linkUrls() is called through linkUrlsAsync().");
}

/** @server */
export async function linkUrlsAsync(): Promise<PlaidLinkUrls> {
  if (!hooks.linkUrls) {
    return {};
  }

  return await hooks.linkUrls();
}
