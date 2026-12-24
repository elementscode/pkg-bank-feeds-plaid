import { Request, Response } from "@elements/app";
import { createHash, createPublicKey, timingSafeEqual, verify } from "#crypto";
import { SyncItemJob } from "./jobs/sync-item";
import { PlaidError, PlaidWebhookKey, webhookVerificationKeyGet } from "./plaid";
import { findItemId } from "./services";

/* A webhook older than this many seconds is refused, as Plaid's documentation says. */
const MAX_AGE_SECONDS = 5 * 60;

/*
 * How long a fetched key is used before it is fetched again. Plaid expires
 * a key when it rotates its keys, and says so in the key's `expired_at`, so
 * a key kept longer than this could be used after Plaid expired it.
 */
const KEY_MAX_AGE_MS = 60 * 60_000;

/* Plaid's public keys by key id, each with the time it was fetched. */
const keys = new Map<string, { key: PlaidWebhookKey; fetchedAt: number }>();

/** Thrown when a webhook's signature does not prove it came from Plaid. */
export class WebhookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookError";
  }
}

function decodePart<T>(part: string): T {
  try {
    return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as T;
  }
  catch {
    throw new WebhookError("The Plaid-Verification header is not a JWT.");
  }
}

/**
 * How many key ids Plaid answered it does not have are remembered: 100. The
 * oldest is forgotten when a new one is added, so the list never grows past
 * this number.
 */
export const MAX_UNKNOWN_KEY_IDS = 100;

/* The longest key id that is looked up or remembered. Plaid's key ids are UUIDs, 36 characters. */
const MAX_KEY_ID_LENGTH = 128;

/*
 * The key ids Plaid answered it does not have, since this process started,
 * in the order they were asked. A webhook that names one of them is refused
 * without a request to Plaid, so a caller who repeats an invented key id
 * makes the app call Plaid once.
 */
const unknownKeyIds = new Set<string>();

function rememberUnknown(keyId: string): void {
  unknownKeyIds.add(keyId);

  if (unknownKeyIds.size > MAX_UNKNOWN_KEY_IDS) {
    /* A Set keeps the order its values were added in, so the first is the oldest. */
    for (const oldest of unknownKeyIds) {
      unknownKeyIds.delete(oldest);
      break;
    }
  }
}

/*
 * The key with the id: the fetched one while it is less than an hour old,
 * or else fetched from Plaid again. Throws a WebhookError for a key id
 * Plaid does not have: Plaid answers such a request with status 400.
 */
function keyFor(keyId: string, now: Date): PlaidWebhookKey {
  const cached = keys.get(keyId);

  if (cached && now.getTime() - cached.fetchedAt < KEY_MAX_AGE_MS) {
    return cached.key;
  }

  if (keyId.length > MAX_KEY_ID_LENGTH || unknownKeyIds.has(keyId)) {
    throw new WebhookError("The webhook names a key Plaid does not have.");
  }

  let key: PlaidWebhookKey;

  try {
    key = webhookVerificationKeyGet(keyId);
  }
  catch (err) {
    /* Any other failure, such as Plaid being unreachable, says nothing about the key id and is thrown on. */
    if (!(err instanceof PlaidError) || err.status !== 400) {
      throw err;
    }

    rememberUnknown(keyId);

    throw new WebhookError("The webhook names a key Plaid does not have.");
  }

  keys.set(keyId, { key, fetchedAt: now.getTime() });

  return key;
}

/**
 * Checks that a webhook came from Plaid, the way Plaid documents it. The
 * `Plaid-Verification` header is a JWT signed with ES256. Its key id names
 * a public key read from /webhook_verification_key/get. Its payload holds
 * when it was signed and the SHA-256 of the request body. Throws a
 * WebhookError when the algorithm is not ES256, the key has expired, the
 * signature does not verify, the JWT is older than five minutes, or the
 * body's hash differs.
 *
 * @server
 */
export function verifyWebhook(body: Uint8Array, header: string | undefined, now: Date = new Date()): void {
  const parts = (header ?? "").split(".");

  if (parts.length !== 3) {
    throw new WebhookError("The Plaid-Verification header is missing.");
  }

  const head = decodePart<{ alg?: string; kid?: string } | null>(parts[0]);

  if (!head || head.alg !== "ES256" || typeof head.kid !== "string" || head.kid === "") {
    throw new WebhookError("The webhook is not signed with ES256.");
  }

  const jwk = keyFor(head.kid, now);
  if (jwk.expired_at) {
    throw new WebhookError("The webhook is signed with an expired key.");
  }

  const publicKey = createPublicKey({
    key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y },
    format: "jwk",
  });

  /* A JWT signature is the two numbers r and s side by side, not the DER form Node expects by default. */
  const signed = verify(
    "sha256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    Buffer.from(parts[2], "base64url"),
  );

  if (!signed) {
    throw new WebhookError("The webhook's signature does not verify.");
  }

  const payload = decodePart<{ iat?: number; request_body_sha256?: string }>(parts[1]);

  if (typeof payload.iat !== "number" || now.getTime() / 1000 - payload.iat > MAX_AGE_SECONDS) {
    throw new WebhookError("The webhook is more than five minutes old.");
  }

  const expected = Buffer.from(payload.request_body_sha256 ?? "", "utf8");
  const actual = Buffer.from(createHash("sha256").update(body).digest("hex"), "utf8");

  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new WebhookError("The webhook's body does not match its signature.");
  }
}

interface WebhookBody {
  webhook_type?: string;
  webhook_code?: string;
  item_id?: string;
}

/**
 * Acts on a verified webhook body. SYNC_UPDATES_AVAILABLE for a linked
 * bank schedules its sync as a job and returns the job's id. Every other
 * webhook returns null.
 *
 * @server
 */
export function handleWebhook(body: WebhookBody): string | null {
  if (body.webhook_type !== "TRANSACTIONS" || body.webhook_code !== "SYNC_UPDATES_AVAILABLE") {
    return null;
  }

  const id = findItemId(body.item_id ?? "");

  if (!id) {
    return null;
  }

  return new SyncItemJob({ itemId: id }).schedule();
}

/**
 * The route Plaid posts webhooks to. It has no session, so it does not
 * call authorize. It answers 401 unless the signature verifies.
 */
export default function route(req: Request, res: Response) {
  const bytes = req.bytes();

  try {
    verifyWebhook(bytes, req.headers["plaid-verification"] as string | undefined);
  }
  catch (err) {
    if (!(err instanceof WebhookError)) {
      throw err;
    }

    res.status(401).send("The webhook was refused.");

    return;
  }

  handleWebhook(JSON.parse(bytes.toString("utf8")) as WebhookBody);

  return { received: true };
}
