// Boots the assistant on QR Receipt Check. This site registers only read actions, so
// there is no confirmation dialog to configure (nothing changes on the visitor's behalf).
import { AssistantMount } from "./js/assistant-mount.js";

export const GREETING = "I explain QR receipt checks by their IDs (C01 to C12) and can run the checks on a QR text you paste here. The verdict always comes from the page's code, not from me.";
export const mount = new AssistantMount({ greeting: GREETING, dialogs: {} });

if (typeof window !== "undefined") {
  await mount.start(new URL("./", import.meta.url).href);
}
