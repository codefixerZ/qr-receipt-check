// S+ (UI-REVIEW-2): the Agent relay, the receipt notes, Demo / My model and the Play driver.
// The relay and the page read fields, classes, ids and storage slots of the pinned runtime
// (site-claims/runtime/). These tests run the real runtime on the scripted demo model and
// fail if any of them moves (SPIKE-DEMO-MODE risk 4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadSamplePage, APP, CHECKER, CLAIMS } from "./helpers/two-sites.mjs";
import { demoTurn } from "./helpers/demo-turn.mjs";
import { NOW } from "../shared/fixtures.mjs";

const { RelayModel, RELAY_TRACE_FIELDS, splitRequest, withoutDemoNote } = await import(path.join(APP, "site-claims/js/relay-model.js"));
const { notesFor, checkRange, verdictSentence } = await import(path.join(APP, "site-claims/js/receipt-focus.js"));
const { TAB_SLOTS, PROFILE_STORE, DEMO_FLAG, useDemoInThisTab, leaveDemoInThisTab, demoOverrideActive, savedSetupName } = await import(path.join(APP, "site-claims/js/model-mode.js"));
const { canPlay, DemoPlayer, PLAY_REFUSED } = await import(path.join(APP, "site-claims/js/demo-player.js"));
const { AssistantMount, TEMPLATE_STATUS, DEMO_BADGE_TEXT } = await import(path.join(APP, "site-claims/js/assistant-mount.js"));
const { DEMO_STEPS, DEMO_QUESTIONS, decide } = await import(path.join(APP, "shared/demo-model.js"));
const { Engine } = await import(path.join(APP, "site-claims/runtime/engine.js"));
const UI = readFileSync(path.join(APP, "site-claims/runtime/ui.js"), "utf8");
const BYOK = readFileSync(path.join(APP, "site-claims/runtime/byok.js"), "utf8");
const OWN = new URL(CLAIMS).host;
const PEER_HOST = new URL(CHECKER).host;
const STAYS = ["Your name and employee ID", "An API key: none is used in the demo", "The other 5 receipts"];

/** Run one demo turn and draw it with RelayModel, the way site.js wires the hooks. */
async function relayTurn(message, options = {}) {
  const page = await loadSamplePage(NOW);
  const model = new RelayModel({ ownHost: OWN, peerName: (h) => (h === PEER_HOST ? "QR Receipt Check" : h) });
  const receiptForQr = (qr) => page.receipts.find((r) => r.payload === qr)?.id ?? null;
  // Wired as site.js wires it: the live trace plus the consent and dialog hooks.
  const run = await demoTurn(message, {
    ...options,
    onTrace: (ev) => model.onEvent(ev),
    onConsentAsked: (info) => model.consentAsked(info, STAYS, receiptForQr),
    onConsentDecided: (info, d) => model.consentDecided(info, d),
    onReview: (items) => model.reviewAsked(items),
    onReviewed: (ok) => model.reviewDecided(ok),
  });
  assert.equal(run.error, null, run.error?.stack);
  model.setAnswer(run.result.text);
  return { run, model, page };
}

test("relay: the C08 question draws both lanes, the gate and the answer from the real trace", async () => {
  const { run, model } = await relayTurn("Ask the QR checker what warning C08 on receipt 3 means.");
  const kinds = model.steps.map((s) => `${s.lane}:${s.kind}`);
  assert.deepEqual(kinds, ["desk:you", "desk:agent", "span:consent", "peer:agent", "desk:answer"]);
  const desk = model.steps[1];
  assert.equal(desk.title, "claim_desk_assistant");
  assert.deepEqual(desk.calls.map((c) => [c.name, c.receipt, c.result]), [["get_receipt", 3, "verdict Warning"]]);
  const peer = model.steps[3];
  assert.equal(peer.title, "qr_check_assistant");
  assert.equal(peer.cross, "out");
  assert.equal(peer.origin, PEER_HOST, "the peer step sits in the other site's lane");
  assert.match(peer.text, /^Loaded by URL/);
  assert.deepEqual(peer.calls.map((c) => [c.name, c.result]), [["check_invoice_qr", "verdict Warning"]]);
  const answer = model.steps[4];
  assert.equal(answer.back, true);
  assert.deepEqual(answer.cites, ["C08"]);
  // The relay drops the script's closing "(Demo: …)" note: the SCRIPTED tag says it once.
  assert.match(run.result.text, /\(Demo: the wording is scripted/);
  assert.equal(answer.text, withoutDemoNote(run.result.text));
  assert.doesNotMatch(answer.text, /\(Demo:/);
  assert.equal(model.consent.state, "allowed");
  assert.equal(model.consent.peerOrigin, PEER_HOST);
  assert.match(model.consent.crosses[0], /^Receipt 3 QR text \(\d+ bytes\)$/);
  assert.equal(model.consent.crosses[1], "The question");
  assert.match(model.consent.requestText, /^Explain warning C08 for this QR: [A-Za-z0-9+/]{40,}={0,2}$/);
  assert.deepEqual(model.consent.stays, STAYS);
  assert.equal(model.receiptId, 3);
  const note = model.peerNotes.get(3);
  assert.equal(note.state, "answered");
  assert.match(note.text, /verdict Warning\. C08 warning: VAT 8\.00 is not 15\/115/);
  const meta = model.meta();
  assert.equal(meta.consents, 1);
  assert.equal(meta.mock, true);
  assert.ok(meta.models >= 4, `${meta.models} model calls`);
  assert.equal(model.status, "done");
  assert.ok(model.durationMs > 0);
});

test("relay: Decline greys the other lane, the peer is not contacted, the note says so", async () => {
  const { run, model } = await relayTurn("Ask the QR checker what warning C08 on receipt 3 means.", { consent: "decline" });
  assert.equal(run.setup.web.requestsTo(CHECKER, null).length, 0);
  assert.equal(model.consent.state, "declined");
  assert.ok(!model.steps.some((s) => s.lane === "peer" && s.kind === "agent"), "no peer agent ran");
  const declined = model.steps.find((s) => s.kind === "declined");
  assert.equal(declined.lane, "peer");
  assert.equal(declined.title, "Not contacted");
  assert.equal(model.peerNotes.get(3).state, "declined");
  assert.equal(model.steps.at(-1).back, false);
});

test("relay: an agent's change shows the dialog step and what the visitor chose", async () => {
  const kept = await relayTurn("Exclude receipt 5, it's a personal meal.", { confirm: false });
  const review = kept.model.steps.find((s) => s.kind === "review");
  assert.equal(review.state, "kept");
  assert.equal(kept.model.receiptId, 5);
  assert.equal(kept.page.receipts[4].excluded, false);
  const done = await relayTurn("Exclude receipt 5, it's a personal meal.", { confirm: true });
  const ok = done.model.steps.find((s) => s.kind === "review");
  assert.equal(ok.state, "confirmed");
  assert.equal(ok.title, "You confirmed");
  assert.equal(done.page.receipts[4].excluded, true);
  assert.deepEqual(done.model.steps.find((s) => s.kind === "agent").calls.map((c) => [c.name, c.receipt]), [["exclude_receipt", 5]]);
});

test("relay: every trace field it reads exists in the pinned runtime's events (fails if one is renamed)", async () => {
  const runs = [
    await demoTurn("Ask the QR checker what warning C08 on receipt 3 means."),
    await demoTurn("Ask the QR checker what warning C08 on receipt 3 means.", { consent: "decline" }),
    await demoTurn("Exclude receipt 5, it's a personal meal.", { confirm: true }),
  ];
  const events = runs.flatMap((r) => r.trace);
  const optional = new Set(["error"]);
  for (const [kind, fields] of Object.entries(RELAY_TRACE_FIELDS)) {
    const ofKind = events.filter((e) => e.kind === kind);
    assert.ok(ofKind.length, `no ${kind} event in the trace`);
    for (const field of fields) {
      if (optional.has(field)) continue;
      assert.ok(ofKind.some((e) => Object.hasOwn(e, field)), `${kind}.${field} is gone from the runtime's trace`);
    }
  }
  const remoteTool = events.find((e) => e.kind === "tool" && e.tool === "qr_receipt_check_ksa_invoice_qr_check");
  assert.equal(remoteTool.toolKind, "remote network", "a peer call is not a 'website' tool");
  assert.ok(events.some((e) => e.kind === "tool" && e.toolKind === "website" && e.origin === PEER_HOST), "the peer's own site action is traced on its origin");
});

test("the runtime classes, ids and texts the page hooks into are still in the pinned ui.js", () => {
  for (const needle of [
    'class="ns-llmbadge mock"', "ns-consent-actions", 'data-d="allow"', 'data-d="always"', 'data-d="decline"',
    'id="ns-input"', 'id="ns-send"', 'id="ns-status-text"', "ns-turn-status-text", 'id="ns-devtoggle"', "data-turn-active",
    'data-ns-slot="settings"', "ns-settings", "#ns-msgs", "ns-consent-title",
  ]) assert.ok(UI.includes(needle), `ui.js no longer has ${needle}`);
  for (const text of Object.keys(TEMPLATE_STATUS)) assert.ok(UI.includes(text), `ui.js no longer says ${text}; drop the override`);
  assert.ok(UI.includes("data-dev"), "Developer toggle attribute");
  assert.match(DEMO_BADGE_TEXT, /scripted/);
});

test("Demo / My model: the tab slots match byok.js, and 'Use the demo' keeps the saved key", async () => {
  for (const name of [...Object.values(TAB_SLOTS), PROFILE_STORE]) assert.ok(BYOK.includes(`"${name}"`), `byok.js no longer uses ${name}`);
  const mem = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), get size() { return m.size; }, map: m };
  };
  const local = mem();
  const session = mem();
  const saved = { version: 1, selectedId: "p1", updatedAt: "2026-12-01T00:00:00Z", profiles: [{ id: "p1", name: "My OpenRouter", key: "sk-or-test", model: "google/gemma-4-31b-it:free", router: "", runner: false, updatedAt: "2026-12-01T00:00:00Z" }] };
  local.setItem(PROFILE_STORE, JSON.stringify(saved));
  const before = { local: globalThis.localStorage, session: globalThis.sessionStorage };
  globalThis.localStorage = local;
  globalThis.sessionStorage = session;
  try {
    const byok = await import(path.join(APP, "site-claims/runtime/byok.js"));
    const { selectTopRouter } = await import(path.join(APP, "site-claims/runtime/engine.js"));
    const manifest = JSON.parse(readFileSync(path.join(APP, "site-claims/agent-manifest.json"), "utf8"));
    const pick = () => {
      const tab = byok.loadTabByokSetup(byok.getSelectedByokProfile());
      return selectTopRouter(manifest, tab.router, tab.key, tab.model);
    };
    assert.equal(savedSetupName(local), "My OpenRouter");
    assert.equal(pick().mock, false, "a saved key upgrades to OpenRouter");
    assert.equal(useDemoInThisTab(session), true);
    assert.equal(demoOverrideActive(session), true);
    const demo = pick();
    assert.equal(demo.mock, true, "the tab's empty setup wins: the scripted demo answers");
    assert.equal(demo.baseUrl, manifest.llm_router.base_url);
    assert.equal(JSON.parse(local.getItem(PROFILE_STORE)).profiles[0].key, "sk-or-test", "the saved key is untouched");
    assert.equal(leaveDemoInThisTab(session), true);
    assert.equal(session.getItem(DEMO_FLAG), null);
    for (const name of Object.values(TAB_SLOTS)) assert.equal(session.getItem(name), null);
    assert.equal(pick().mock, false, "My model: the saved setup applies again");
    // A setup the visitor applied in this tab is not removed by "My model".
    useDemoInThisTab(session);
    session.setItem(TAB_SLOTS.key, "sk-or-tab");
    leaveDemoInThisTab(session);
    assert.equal(session.getItem(TAB_SLOTS.key), "sk-or-tab");
  } finally {
    globalThis.localStorage = before.local;
    globalThis.sessionStorage = before.session;
    if (before.local === undefined) delete globalThis.localStorage;
    if (before.session === undefined) delete globalThis.sessionStorage;
  }
});

test("Play refuses to run without the browser consent hook, and sends only the scripted questions", () => {
  // A bare Engine has no onConsent hook, and then allows every peer (headless default).
  const bare = new Engine({ originUrl: "http://localhost:8081" });
  assert.equal(bare.onConsent, null);
  const mount = new AssistantMount({});
  mount.engine = bare;
  assert.equal(mount.consentHookInstalled(), false);
  assert.deepEqual(canPlay(mount), { ok: false, reason: PLAY_REFUSED });
  assert.deepEqual(canPlay(null), { ok: false, reason: PLAY_REFUSED });
  // Wrapped, but not in a browser page (no consent card in a document): still refused.
  mount.defaultConsent = async () => "allow";
  mount.boundConsent = mount.consent.bind(mount);
  bare.onConsent = mount.boundConsent;
  assert.equal(mount.consentHookInstalled(), false);
  const said = [];
  const player = new DemoPlayer({ mount, say: (t) => said.push(t), loadSamples: async () => true });
  assert.equal(player.ask("c08"), false);
  assert.equal(player.ask("anything else"), false);
  assert.deepEqual(said, [PLAY_REFUSED]);
  assert.equal(player.next().id, "c08");
  // Every scripted question has a tool-backed first step in the script (not the fallback text).
  assert.deepEqual(DEMO_QUESTIONS, DEMO_STEPS.map((s) => s.question));
  for (const q of DEMO_QUESTIONS) {
    const first = decide({ role: "caller", user: q, results: [] });
    assert.ok(first.tool, `${q} → ${JSON.stringify(first)}`);
  }
  assert.match(decide({ role: "caller", user: "Tell me a joke", results: [] }).text, /scripted answers for 5 questions/);
});

test("consent and dialogs accept only the visitor's own click (isTrusted), or a forwarded one", () => {
  assert.equal(AssistantMount.consentClickAllowed({ isTrusted: true }), true);
  assert.equal(AssistantMount.consentClickAllowed({ isTrusted: false }), false);
  assert.equal(AssistantMount.consentClickAllowed({ isTrusted: false }, true), true);
  assert.equal(AssistantMount.consentClickAllowed(null), false);
  const mount = new AssistantMount({});
  assert.equal(mount.answerConsent("allow", { isTrusted: false }), false);
  assert.equal(mount.answerConsent("hack", { isTrusted: true }), false);
  const src = readFileSync(path.join(APP, "shared/assistant-mount.js"), "utf8");
  assert.match(src, /if \(event\.isTrusted\) dialog\.close\("confirm"\)/, "the dialog's confirm button ignores scripted clicks");
});

test("scripted finalise: the dialog decides; refusing changes nothing", async () => {
  const page = await loadSamplePage(NOW);
  const no = await demoTurn("Finalise the claim.", { confirm: false });
  assert.equal(no.error, null, no.error?.stack);
  assert.equal(no.result.text, "OK, not finalised. Nothing changed.");
  assert.equal(page.final, null);
  const yes = await demoTurn("Finalise the claim.", { confirm: true });
  assert.match(yes.result.text, /^Claim CLM-\d{8}-[0-9A-F]{4} is final: 6 receipts, 612\.50 SAR included/);
  assert.ok(page.final);
});

test("receipt notes: receipt 3 has C08 on the VAT line, the peer's answer, and C01–C07 pass", async () => {
  const page = await loadSamplePage(NOW);
  const state = page.getState();
  const rows = page.rows();
  const view = { receipt: page.receipts[2], row: rows[2], summary: state.receipts[2], policy: page.policy, mock: true };
  const plain = notesFor(view);
  assert.deepEqual(plain.map((n) => [n.n, n.tone, n.line, n.title]), [
    [1, "warn", "vat", "C08 · VAT not 15/115"],
    [2, "ok", "qr", "C01–C07 pass"],
  ]);
  assert.match(plain[0].who, /^Check by code · qrcheck-lib v/);
  const withPeer = notesFor({ ...view, peer: { state: "answered", text: "QR Receipt Check answered:\n\nI ran check_invoice_qr: verdict Warning.\n\n(Demo: the wording is scripted; the checks and results quoted are real.)" } });
  assert.deepEqual(withPeer.map((n) => n.tone), ["warn", "peer", "ok"]);
  assert.equal(withPeer[1].body, "“I ran check_invoice_qr: verdict Warning.”");
  assert.match(withPeer[1].who, /scripted \(demo\)/);
  assert.equal(notesFor({ ...view, peer: { state: "pending" } })[1].title, "QR Receipt Check · waiting for your OK");
  assert.equal(notesFor({ ...view, peer: { state: "declined" } })[1].title, "QR Receipt Check · not asked");
  assert.equal(verdictSentence(rows[2], page.receipts[2], plain), "Can be claimed. 1 note for the bookkeeper.");
  // Receipt 5: over the meals cap (P2) is a policy note; receipt 6 is unreadable.
  const p2 = notesFor({ receipt: page.receipts[4], row: rows[4], summary: state.receipts[4], policy: page.policy });
  assert.ok(p2.some((n) => n.tone === "policy" && /^P2 · Over the meals cap/.test(n.title)));
  const six = notesFor({ receipt: page.receipts[5], row: rows[5], summary: state.receipts[5], policy: page.policy });
  assert.equal(six[0].title, "C01 · No QR code found");
  assert.equal(checkRange(["C01", "C02", "C03"]), "C01–C03");
  assert.equal(checkRange(["C01", "C03"]), "C01, C03");
});

test("splitRequest: the gate counts the exact bytes that cross", () => {
  const qr = "A".repeat(60);
  const parts = splitRequest(`Explain warning C08 for this QR: ${qr}`);
  assert.equal(parts.qr, qr);
  assert.equal(parts.qrBytes, 60);
  assert.equal(parts.question, "Explain warning C08 for this QR");
  assert.equal(parts.bytes, new TextEncoder().encode(`Explain warning C08 for this QR: ${qr}`).length);
  assert.deepEqual(splitRequest("What is C08?"), { qr: "", qrBytes: 0, question: "What is C08?", bytes: 12 });
});

test("clean finale: 'Remove what can't go in' proposes one exclusion per unfixable receipt, each in its own dialog", async () => {
  const { run, model, page } = await relayTurn("Remove the receipts that can't go in.", { confirm: true });
  const reviews = model.steps.filter((s) => s.kind === "review");
  assert.deepEqual(reviews.map((s) => s.state), ["confirmed", "confirmed"]);
  assert.deepEqual(model.steps.find((s) => s.kind === "agent").calls.map((c) => [c.name, c.receipt]), [["list_receipts", null], ["exclude_receipt", 4], ["exclude_receipt", 6]]);
  assert.deepEqual(page.receipts.filter((r) => r.excluded).map((r) => [r.id, r.excludeReason]), [[4, "duplicate of receipt 2 (C12)"], [6, "no readable QR code (C01); retake the photo"]]);
  assert.match(run.result.text, /Receipt 2: claimed 64\.00 but the QR says 46\.00 \(C11\)\. Fix the claimed amount on the page/);
  // Fixing receipt 2 on the page leaves nothing flagged; then the scripted finalise ends clean.
  assert.equal(page.setClaimed(2, "46.00").ok, true);
  assert.equal(page.totals().problems_included, 0);
  const fin = await demoTurn("Finalise the claim.", { confirm: true });
  assert.match(fin.result.text, /^Claim CLM-\d{8}-[0-9A-F]{4} is final: 4 receipts, 491\.00 SAR included/);
  // Kept by the visitor: nothing changes.
  const kept = await relayTurn("Remove the receipts that can't go in.", { confirm: false });
  assert.equal(kept.page.receipts.filter((r) => r.excluded).length, 0);
  assert.match(kept.run.result.text, /Receipt 4: you kept it\.\n- Receipt 6: you kept it\./);
});

test("light theme is declared on every page, and no dark rules or the old '.x' chip class remain", () => {
  for (const page of ["site-claims/index.html", "site-checker/index.html", "site-claims/conformance.html", "site-checker/conformance.html"]) {
    assert.match(readFileSync(path.join(APP, page), "utf8"), /<meta name="color-scheme" content="light">/, page);
  }
  const css = readFileSync(path.join(APP, "shared/site.css"), "utf8");
  assert.doesNotMatch(css, /prefers-color-scheme/);
  assert.doesNotMatch(css, /(^|[\s,}])\.x[\s.:{,]/m, "a bare .x rule would also match the ledger's struck-through amount (span.a.x)");
  assert.match(css, /@container focus \(min-width: 600px\)/);
});
