// Registers QR Receipt Check's actions with the agent runtime. All are reads: this site
// changes nothing on anyone's behalf, so there is no write to confirm (spec section 3.1).
import { CheckerActions } from "./js/checker-actions.js";
import { CheckerPage } from "./js/checker-page.js";

export function definitions() {
  return [
    CheckerActions.checkInvoiceQr(),
    CheckerActions.describeChecks(),
    {
      name: "get_page_results",
      description: "Read the results the visitor sees on this page now: each checked QR with its verdict, checks and fields. Changes nothing. Call it when the visitor asks about 'this result' or 'my receipt'.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => CheckerPage.page.getResults(),
    },
  ];
}

export function registerActions(actions) {
  for (const d of definitions()) actions.register(d);
}
