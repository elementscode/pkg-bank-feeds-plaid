import { Router } from "@elements/app";
import link from "./pages/link";
import back from "./pages/return";
import webhook from "./webhook";

/**
 * The Plaid pages and the webhook route. The app mounts it at the path it
 * passed to configure, before the bank-feeds router when that one is
 * mounted at "/bank/*":
 *
 *   app.route("/bank/plaid/*", router);
 *
 * @server
 */
export const router: Router = new Router();

router.route("/", link);
router.route("/return", back);

router.route({
  method: "post",
  path: "/webhook",
  handler: webhook,
});
