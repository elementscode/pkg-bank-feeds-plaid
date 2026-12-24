import { ForbiddenError, Request, Response, test, equal, session } from "@elements/app";
import { configure } from "./configure";
import loadLink from "./pages/link";
import loadReturn from "./pages/return";
import { setPlaidTransport } from "./plaid";
import { finishLink, newLinkToken, syncItemNow, unlinkItem } from "./rpc";
import { listItems } from "./services";

/* The id of the user each test signs in as: the package refuses every page and rpc function for nobody. */
const SIGNED_IN = "00000000-0000-4000-8000-0000000000aa";

const NO_ID = "00000000-0000-4000-8000-000000000000";

const REQ = { params: {}, query: {} } as unknown as Request;
const RES = {} as Response;

const REFUSED = "refused after a wait";

/** Whether the call throws a ForbiddenError, the error the package throws when the hook does not return true. */
async function forbidden(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof ForbiddenError;
  }

  return false;
}

/** The message of what the call throws, or "" when it throws nothing. */
async function thrown(call: () => unknown): Promise<string> {
  try {
    await call();
  } catch (error) {
    return (error as Error).message;
  }

  return "";
}

/* The tests are nested in one block so they run one after another: they
   share the hooks that configure() sets. */
test("an async authorize hook", () => {
  test("a hook that refuses after a wait refuses both pages and every rpc function, and Plaid is never called", async () => {
    session.login(SIGNED_IN);

    const paths: string[] = [];

    // Plaid is never reached: a refused function stops before it sends.
    setPlaidTransport((path) => {
      paths.push(path);

      return {};
    });

    // A hook that reads the user's roles from the database answers late.
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {
      authorize: async () => {
        await Promise.resolve();

        throw new Error(REFUSED);
      },
    });

    equal(await thrown(() => loadLink(REQ, RES)), REFUSED);
    equal(await thrown(() => loadReturn(REQ, RES)), REFUSED);
    equal(await thrown(() => newLinkToken()), REFUSED);
    equal(await thrown(() => finishLink("public-sandbox-test", "Test Bank")), REFUSED);
    equal(await thrown(() => syncItemNow(NO_ID)), REFUSED);
    equal(await thrown(() => unlinkItem(NO_ID)), REFUSED);

    equal(paths, []);
    equal(listItems().length, 0);

    setPlaidTransport();
  });

  test("a hook that returns nothing refuses", async () => {
    session.login(SIGNED_IN);

    // A hook written for the old rule, where only a throw refused, allows nothing.
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, { authorize: (() => {}) as unknown as () => boolean });

    equal(await forbidden(() => loadLink(REQ, RES)), true);
  });

  test("an async hook that returns true allows", async () => {
    session.login(SIGNED_IN);

    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {
      authorize: async () => {
        await Promise.resolve();

        return true;
      },
    });

    equal(await thrown(() => loadLink(REQ, RES)), "");
  });

  test("an async hook that returns false refuses", async () => {
    session.login(SIGNED_IN);

    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {
      authorize: async () => {
        await Promise.resolve();

        return false;
      },
    });

    equal(await forbidden(() => loadLink(REQ, RES)), true);
  });
});
