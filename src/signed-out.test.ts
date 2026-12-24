import { AuthError, Request, Response, test, equal, session, db } from "@elements/app";
import { listAccounts } from "@elements/bank-feeds";
import { configure } from "./configure";
import loadLink from "./pages/link";
import loadReturn from "./pages/return";
import { setPlaidTransport } from "./plaid";
import * as rpc from "./rpc";
import { listItems } from "./services";

const REQ = { params: {}, query: {} } as unknown as Request;
const RES = {} as Response;

/** Whether the call throws an AuthError, the error a missing sign-in gives. */
async function needsSignIn(call: () => unknown): Promise<boolean> {
  try {
    await call();
  } catch (error) {
    return error instanceof AuthError;
  }

  return false;
}

/* A linked bank written straight to the table, so the test reaches no vendor. */
function storedItem(): string {
  return db.query<{ id: string }>`
    insert into bankFeedsPlaid.items (
      vendorId,
      accessToken
    ) values (
      'item-signed-out',
      'access-signed-out'
    )
    returning id
  `.firstOrThrow().id;
}

test("nobody signed in", () => {
  test("with a hook that allows everything, both pages and every rpc function refuse, nothing is written and Plaid is never called", async () => {
    const id = storedItem();
    const paths: string[] = [];
    let asked = 0;

    setPlaidTransport((path) => {
      paths.push(path);

      return {};
    });

    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, {
      authorize: () => {
        asked++;

        return true;
      },
    });

    equal(session.isLoggedIn(), false);

    /* One row for each page's load. */
    const pages: Record<string, () => unknown> = {
      link: () => loadLink(REQ, RES),
      return: () => loadReturn(REQ, RES),
    };

    /* One row for each function src/rpc.ts exports. The names are compared with the module's below. */
    const calls: Record<string, () => unknown> = {
      newLinkToken: () => rpc.newLinkToken(),
      finishLink: () => rpc.finishLink("public-sandbox-test", "Test Bank"),
      syncItemNow: () => rpc.syncItemNow(id),
      unlinkItem: () => rpc.unlinkItem(id),
    };

    equal(Object.keys(calls).sort(), Object.keys(rpc).sort());

    for (const [name, call] of [...Object.entries(pages), ...Object.entries(calls)]) {
      equal([name, await needsSignIn(call)], [name, true]);
    }

    equal(asked, 0);
    equal(paths, []);
    equal(listItems().map((item) => [item.id, item.lastSyncedAt]), [[id, null]]);
    equal(listAccounts().length, 0);

    setPlaidTransport();
  });

  test("the same page is allowed once a user is signed in", async () => {
    configure({ clientId: "client", secret: "secret", environment: "sandbox" }, { authorize: () => true });
    session.login("00000000-0000-4000-8000-0000000000aa");

    equal(await needsSignIn(() => loadLink(REQ, RES)), false);
  });
});
