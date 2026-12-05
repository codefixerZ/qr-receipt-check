// Demo / My model: which model answers in this tab (SPIKE-DEMO-MODE risk 2).
//
// With no key, the runtime runs on the manifest's default router: the scripted demo model,
// labelled mock. With a key (pasted, or Connect with OpenRouter) it switches to OpenRouter
// on its own, and it always does when a saved setup exists. To go back to the demo without
// deleting anything, "Use the demo" applies an empty setup to this tab only: the runtime's
// tab slot (runtime/byok.js, loadTabByokSetup) wins over the saved profile, so the key stays
// saved in this browser but is not used here. "My model" removes that tab slot again.
// tests/relay.test.mjs pins the slot names against the pinned byok.js.

/** The runtime's per-tab setup slots (runtime/byok.js). The router slot marks "applied in this tab". */
export const TAB_SLOTS = Object.freeze({ router: "nsweb-byok-router", key: "nsweb-byok-tab-key", model: "nsweb-byok-model" });
/** The runtime's older per-tab key slot with no router (runtime/byok.js, LOOSE_KEY_ITEM). */
export const LOOSE_KEY_SLOT = "nsweb-byok-key";
/** This site's own flag: the tab chose the demo over a saved setup. */
export const DEMO_FLAG = "claimDesk.demoOverride";
/** The runtime's saved profiles (localStorage), read only to name the saved setup. */
export const PROFILE_STORE = "nsweb-byok-profiles-v1";

function storage(kind) {
  try { return globalThis[kind] || null; } catch { return null; }
}

/** The saved setup's display name, or "" when none is saved. Never returns the key. */
export function savedSetupName(local = storage("localStorage")) {
  try {
    const store = JSON.parse(local?.getItem(PROFILE_STORE) || "null");
    const p = store?.profiles?.find((x) => x.id === store.selectedId);
    return p ? String(p.name || "Saved AI setup") : "";
  } catch {
    return "";
  }
}

/** True when this tab uses the demo even though a setup is saved. */
export function demoOverrideActive(session = storage("sessionStorage")) {
  try { return session?.getItem(DEMO_FLAG) === "1"; } catch { return false; }
}

/**
 * Use the demo in this tab: apply an empty setup to the tab only. Nothing saved is deleted.
 *
 * :return: True when the slots were written (the page should reload).
 */
export function useDemoInThisTab(session = storage("sessionStorage")) {
  if (!session) return false;
  try {
    session.setItem(TAB_SLOTS.router, "");
    session.setItem(TAB_SLOTS.key, "");
    session.setItem(TAB_SLOTS.model, "");
    // A key held only in this tab is removed with it (the dialog says so first, QA S-06); a
    // saved setup in localStorage is never touched.
    session.removeItem(LOOSE_KEY_SLOT);
    session.setItem(DEMO_FLAG, "1");
    return true;
  } catch {
    for (const name of [...Object.values(TAB_SLOTS), DEMO_FLAG]) {
      try { session.removeItem(name); } catch { /* nothing */ }
    }
    return false;
  }
}

/**
 * Stop using the demo in this tab: remove the empty tab setup this page wrote, so the saved
 * setup applies again after a reload. A setup the visitor applied in this tab is left alone.
 *
 * :return: True when something was removed (the page should reload).
 */
export function leaveDemoInThisTab(session = storage("sessionStorage")) {
  if (!demoOverrideActive(session)) return false;
  try {
    const empty = Object.values(TAB_SLOTS).every((name) => (session.getItem(name) ?? "") === "");
    if (empty) for (const name of Object.values(TAB_SLOTS)) session.removeItem(name);
    session.removeItem(DEMO_FLAG);
    return true;
  } catch {
    return false;
  }
}
