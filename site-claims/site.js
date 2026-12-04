// Boots the assistant on Claim Desk. Every change the agent can make (category, exclusion,
// finalise) is registered "irreversible" in site-actions.js, so the runtime asks this
// file's dialog first; the dialog shows the receipt, the arguments and this origin.
// The claimant's name and employee ID go into sly_data only (never a prompt or a partner).
import { AssistantMount } from "./js/assistant-mount.js";
import { DIALOGS, reviewDetails } from "./js/desk-dialogs.js";
import { DeskPage } from "./js/desk-page.js";

export const GREETING = "I can tell you which receipts can't go into this claim and why, ask the QR Receipt Check site what a check means, and exclude, recategorise or finalise when you ask. You confirm every change.";

export const mount = new AssistantMount({
  greeting: GREETING,
  dialogs: DIALOGS,
  reviewDetails,
  slyData: () => DeskPage.page.slyData(),
});

if (typeof window !== "undefined") {
  await mount.start(new URL("./", import.meta.url).href);
}
