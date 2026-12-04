// The reads this site shares with other agent sites, through its action bridge. The bridge
// loads this module in a hidden frame on this site's origin, which has no page.
//
// Both reads are pure functions of their input: they read no visitor state and return only
// what they compute from the QR text the caller sends, so they are shared with every
// origin ("*"), as requirements section 3.1 item 3 decides. This site shares no write.
import { CheckerActions } from "../js/checker-actions.js";

export const EVERY_SITE = ["*"];

export function definitions() {
  return [CheckerActions.checkInvoiceQr(), CheckerActions.describeChecks()].map((d) => ({
    ...d,
    availability: "bridge",
    callerOrigins: EVERY_SITE,
  }));
}

export function registerActions(actions) {
  for (const d of definitions()) actions.register(d);
}
