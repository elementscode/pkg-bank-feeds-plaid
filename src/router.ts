import { Router } from "@elements/app";
import webhook from "./webhook";

/**
 * The webhook route, which Plaid posts to. It is the package's only route:
 * the app routes the link page and the return page itself. The route is
 * relative, so the app mounts the router at any path it likes, and gives
 * Plaid that path and "/webhook" in its `linkUrls` hook:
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
