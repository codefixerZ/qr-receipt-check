// The confirmation dialog's words and details for each Claim Desk change. Used by site.js
// (agent calls) and by the page's own Finalise button (js/app.js), so both show the same.
import { DeskPage } from "./desk-page.js";

export const DIALOGS = {
  set_category: {
    title: "Change this receipt's category?",
    sentence: "The assistant asks to change the expense category of one receipt.",
    confirm: "Change category",
    decline: "Keep the category",
  },
  exclude_receipt: {
    title: "Exclude this receipt from the claim?",
    sentence: "The assistant asks to leave this receipt out of the claim. You can put it back on the page before you finalise.",
    confirm: "Exclude receipt",
    decline: "Keep it",
  },
  finalize_claim: {
    title: "Finalise this claim?",
    sentence: "The claim will be locked and get a reference. This cannot be undone.",
    confirm: "Finalise claim",
    decline: "Not yet",
  },
};

function label(id) {
  const r = DeskPage.page.receipts.find((x) => x.id === id);
  return r ? `Receipt ${id} (${r.file})` : `Receipt ${id}`;
}

/**
 * Readable details for one action, from the page's own read-only checks. A refusal opens
 * no dialog: the runtime runs nothing and gives the agent the page's reason.
 */
export function reviewDetails(action, args) {
  const page = DeskPage.page;
  if (action === "set_category") {
    const check = page.checkSetCategory(args);
    if (!check.ok) return { refusal: check.reason };
    return { "Receipt": label(args.id), "From": check.receipt.category, "To": args.category };
  }
  if (action === "exclude_receipt") {
    const check = page.checkExclude(args);
    if (!check.ok) return { refusal: check.reason };
    return { "Receipt": label(args.id), "Reason": check.reason };
  }
  if (action === "finalize_claim") {
    const check = page.checkFinalize(args);
    if (!check.ok) return { refusal: check.reason };
    return check.summary;
  }
  return {};
}
