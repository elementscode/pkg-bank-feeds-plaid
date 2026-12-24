import { plaidOptions } from "./configure";

/**
 * An error Plaid returned. `code` is Plaid's `error_code`, such as
 * "ITEM_LOGIN_REQUIRED". The message never holds the secret or an access
 * token.
 */
export class PlaidError extends Error {
  code: string;
  type: string;
  status: number;

  constructor(path: string, status: number, type: string, code: string, message: string) {
    super(`Plaid ${path} failed: ${code}: ${message}`);
    this.name = "PlaidError";
    this.code = code;
    this.type = type;
    this.status = status;
  }
}

/**
 * Sends one request to Plaid and returns the parsed response. The body it
 * is given has no client id and no secret: the real transport adds them.
 */
export type PlaidTransport = (path: string, body: Record<string, unknown>) => unknown | Promise<unknown>;

interface PlaidErrorBody {
  error_type?: string;
  error_code?: string;
  error_message?: string;
}

/* Posts JSON to https://<environment>.plaid.com with the client id and secret. */
async function fetchTransport(path: string, body: Record<string, unknown>): Promise<unknown> {
  const options = plaidOptions();

  if (!options.clientId?.trim() || !options.secret?.trim()) {
    throw new Error("@elements/bank-feeds-plaid: pass clientId and secret to bankFeedsPlaid.configure().");
  }

  const response = await fetch(`https://${options.environment}.plaid.com${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: options.clientId, secret: options.secret, ...body }),
  });

  const text = await response.text();
  let data: unknown = {};

  try {
    data = JSON.parse(text);
  }
  catch {
    data = {};
  }

  if (!response.ok) {
    const error = data as PlaidErrorBody;

    throw new PlaidError(
      path,
      response.status,
      error.error_type ?? "",
      error.error_code ?? `HTTP_${response.status}`,
      error.error_message ?? "",
    );
  }

  return data;
}

let transport: PlaidTransport = fetchTransport;

/**
 * Replaces the function that sends requests to Plaid. Tests pass one that
 * returns recorded responses. With no argument the real one is put back.
 *
 * @server
 */
export function setPlaidTransport(next?: PlaidTransport): void {
  transport = next ?? fetchTransport;
}

/**
 * Sends one request to Plaid through the transport and returns the parsed
 * response. The build sends each call to postAsync and awaits it.
 *
 * @redirect to=postAsync
 */
function post<T>(path: string, body: Record<string, unknown>): T {
  throw new Error("@elements/bank-feeds-plaid: post() is called through postAsync().");
}

async function postAsync<T>(path: string, body: Record<string, unknown>): Promise<T> {
  return (await transport(path, body)) as T;
}

export interface PlaidAccount {
  account_id: string;
  name: string;
  official_name?: string | null;
  mask?: string | null;
  type: string;
  subtype?: string | null;
  balances?: { iso_currency_code?: string | null };
}

export interface PlaidTransaction {
  transaction_id: string;
  account_id: string;

  /** Dollars. Positive is money leaving the account, the opposite of bank-feeds. */
  amount: number;
  date: string;
  name?: string | null;
  merchant_name?: string | null;
  pending: boolean;
  pending_transaction_id?: string | null;
}

export interface PlaidSyncPage {
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: { transaction_id: string }[];
  next_cursor: string;
  has_more: boolean;
}

export interface PlaidAccounts {
  accounts: PlaidAccount[];
  item?: { item_id?: string; institution_id?: string | null; institution_name?: string | null };
}

/** A public key in JWK form, as /webhook_verification_key/get returns it. */
export interface PlaidWebhookKey {
  alg: string;
  crv: string;
  kid: string;
  kty: string;
  use: string;
  x: string;
  y: string;
  created_at?: number;
  expired_at?: number | null;
}

export interface LinkTokenRequest {
  clientName: string;
  clientUserId: string;
  daysRequested: number;
  webhookUrl: string;
  redirectUri: string;
}

/** @server */
export function linkTokenCreate(request: LinkTokenRequest): string {
  const body: Record<string, unknown> = {
    client_name: request.clientName,
    language: "en",
    country_codes: ["US"],
    user: { client_user_id: request.clientUserId },
    products: ["transactions"],
    transactions: { days_requested: request.daysRequested },
  };

  if (request.webhookUrl !== "") {
    body.webhook = request.webhookUrl;
  }

  if (request.redirectUri !== "") {
    body.redirect_uri = request.redirectUri;
  }

  return post<{ link_token: string }>("/link/token/create", body).link_token;
}

/** @server */
export function publicTokenExchange(publicToken: string): { access_token: string; item_id: string } {
  return post("/item/public_token/exchange", { public_token: publicToken });
}

/** @server */
export function accountsGet(accessToken: string): PlaidAccounts {
  return post("/accounts/get", { access_token: accessToken });
}

/**
 * One page of /transactions/sync. A null cursor asks for the whole
 * history.
 *
 * @server
 */
export function transactionsSync(accessToken: string, cursor: string | null): PlaidSyncPage {
  const body: Record<string, unknown> = { access_token: accessToken, count: 500 };

  if (cursor !== null) {
    body.cursor = cursor;
  }

  return post("/transactions/sync", body);
}

/** @server */
export function itemRemove(accessToken: string): void {
  post("/item/remove", { access_token: accessToken });
}

/** @server */
export function webhookVerificationKeyGet(keyId: string): PlaidWebhookKey {
  return post<{ key: PlaidWebhookKey }>("/webhook_verification_key/get", { key_id: keyId }).key;
}
