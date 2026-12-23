import { ForbiddenError } from "@elements/app";
import { BankFeedsPlaidAction, PlaidEnvironment } from "./models";

/**
 * Plain values from the app's config.jsoc, passed as `config.bankFeedsPlaid`.
 */
export interface BankFeedsPlaidOptions {
  /** The Plaid client id. */
  clientId: string;

  /** The Plaid secret for the environment. It is never logged. */
  secret: string;

  /** Which Plaid the keys belong to. `configure` throws on any other value. */
  environment: PlaidEnvironment;

  /** The path the app routes the link page at, and mounts `router` under. */
  path?: string;

  /** The app's public address, "https://books.example.com". The webhook address is made from it. */
  appUrl?: string;

  /** The address Plaid posts webhooks to. Left out, it is `appUrl` + `path` + "/webhook" when `appUrl` is set. */
  webhookUrl?: string;

  /**
   * The address a bank's OAuth sign in returns to: `appUrl` + `path` +
   * "/return". It must be listed in the Plaid dashboard. Sent only when set.
   */
  redirectUri?: string;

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
}

export interface ResolvedOptions {
  clientId: string;
  secret: string;
  environment: PlaidEnvironment;
  path: string;
  appUrl: string;
  webhookUrl: string;
  redirectUri: string;
  daysRequested: number;
  clientName: string;
}

const DEFAULTS: ResolvedOptions = {
  clientId: "",
  secret: "",
  environment: "sandbox",
  path: "/bank/plaid",
  appUrl: "",
  webhookUrl: "",
  redirectUri: "",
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

  const merged: ResolvedOptions = { ...DEFAULTS, ...opts, environment };

  if (merged.webhookUrl === "" && merged.appUrl !== "") {
    merged.webhookUrl = `${merged.appUrl.replace(/\/$/, "")}${merged.path}/webhook`;
  }

  options = merged;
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

/** @server */
export async function authorizeAsync(action: BankFeedsPlaidAction): Promise<void> {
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
