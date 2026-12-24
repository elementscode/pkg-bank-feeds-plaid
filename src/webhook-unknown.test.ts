import { Request, Response, test, equal } from "@elements/app";
import { configure } from "./configure";
import { PlaidError, setPlaidTransport } from "./plaid";
import route, { MAX_UNKNOWN_KEY_IDS, WebhookError, verifyWebhook } from "./webhook";

const BODY = Buffer.from('{"webhook_type":"TRANSACTIONS","webhook_code":"SYNC_UPDATES_AVAILABLE","item_id":"item-test-1"}');
const NOW = new Date("2026-12-22T12:00:00Z");

/* Each run of the tests asks for key ids of its own, because the package remembers key ids for the process. */
const RUN = `${Date.now()}`;

function part(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/* A Plaid-Verification header in a JWT's form that names a key id. Anybody can write one: it carries no valid signature. */
function unsigned(kid: string): string {
  return `${part({ alg: "ES256", kid, typ: "JWT" })}.${part({ iat: NOW.getTime() / 1000 - 30 })}.AAAA`;
}

/* The recorded answer of Plaid's /webhook_verification_key/get to a key id it does not have: status 400. */
function unknownKey(path: string): PlaidError {
  return new PlaidError(path, 400, "INVALID_INPUT", "INVALID_WEBHOOK_VERIFICATION_KEY_ID", "invalid key_id for webhook verification");
}

/* Counts the requests sent to Plaid and answers each as `answer` says. */
function plaid(answer: (path: string) => Error): { calls: number } {
  const sent = { calls: 0 };

  setPlaidTransport((path) => {
    sent.calls++;

    throw answer(path);
  });

  return sent;
}

/* The name of the error class verifyWebhook throws for the header. */
async function refusal(header: string): Promise<string> {
  try {
    await verifyWebhook(BODY, header, NOW);
  }
  catch (error) {
    return error instanceof WebhookError ? "WebhookError" : (error as Error).name;
  }

  return "";
}

test("a webhook that names a key id Plaid does not have", () => {
  test("is answered 401, and Plaid is asked about the key id once however often it is sent", async () => {
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {});

    const sent = plaid(unknownKey);
    const header = unsigned(`unknown-${RUN}`);
    const statuses: number[] = [];

    const res = {
      status(code: number) {
        statuses.push(code);

        return res;
      },
      send() {},
    } as unknown as Response;

    for (let turn = 0; turn < 5; turn++) {
      await route({ bytes: () => BODY, bytesAsync: async () => BODY, headers: { "plaid-verification": header } } as unknown as Request, res);
    }

    equal(statuses, [401, 401, 401, 401, 401]);
    equal(sent.calls, 1);

    setPlaidTransport();
  });

  test("the key ids remembered are at most 100: the oldest is forgotten when one more is added", async () => {
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {});

    const sent = plaid(unknownKey);

    equal(MAX_UNKNOWN_KEY_IDS, 100);

    for (let at = 0; at <= MAX_UNKNOWN_KEY_IDS; at++) {
      equal(await refusal(unsigned(`bound-${RUN}-${at}`)), "WebhookError");
    }

    equal(sent.calls, MAX_UNKNOWN_KEY_IDS + 1);

    /* The last 100 are remembered: no request. The first was forgotten: one request. */
    equal(await refusal(unsigned(`bound-${RUN}-${MAX_UNKNOWN_KEY_IDS}`)), "WebhookError");
    equal(await refusal(unsigned(`bound-${RUN}-1`)), "WebhookError");
    equal(sent.calls, MAX_UNKNOWN_KEY_IDS + 1);

    equal(await refusal(unsigned(`bound-${RUN}-0`)), "WebhookError");
    equal(sent.calls, MAX_UNKNOWN_KEY_IDS + 2);

    /* A key id longer than any Plaid gives is refused with no request and is not remembered. */
    equal(await refusal(unsigned("k".repeat(200_000))), "WebhookError");
    equal(sent.calls, MAX_UNKNOWN_KEY_IDS + 2);

    /* A header that is a JWT of something other than an object is refused, not an error of the server. */
    equal(await refusal(`${Buffer.from("null").toString("base64url")}.e30.AAAA`), "WebhookError");
    equal(await refusal(`${part({ alg: "ES256", kid: { toString: "x" } })}.e30.AAAA`), "WebhookError");

    setPlaidTransport();
  });

  test("a failure of Plaid that says nothing about the key id is thrown on and not remembered", async () => {
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {});

    const sent = plaid((path) => new PlaidError(path, 500, "API_ERROR", "INTERNAL_SERVER_ERROR", "An unexpected error occurred."));
    const header = unsigned(`unreachable-${RUN}`);

    equal(await refusal(header), "PlaidError");
    equal(await refusal(header), "PlaidError");
    equal(sent.calls, 2);

    setPlaidTransport();
  });
});
