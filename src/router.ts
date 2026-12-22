import { Router } from "@elements/app";
import webhook from "./webhook";

/**
 * The webhook route, which Plaid posts to. It is the package's only route:
 * the app routes the link page and the return page itself. The app mounts
 * the router under the path it passed to configure, after its own routes
 * for those two pages:
 *
 *   app.route("/bank/plaid/*", router);
 *
 * @server
 */
export const router: Router = new Router();

router.route({
  method: "post",
  path: "/webhook",
  handler: webhook,
});
