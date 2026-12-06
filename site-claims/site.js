// Boots the assistant on Claim Desk, with the Agent relay, the "Play the 60-second demo"
// driver and the Demo / My model switch. Every change the agent can make (category,
// exclusion, finalise) is registered "irreversible" in site-actions.js, so the runtime asks
// this page's dialog first; the dialog shows the receipt, the arguments and this origin.
// The claimant's name and employee ID go into sly_data only (never a prompt or a partner).
import { AssistantMount } from "./js/assistant-mount.js";
import { DIALOGS, reviewDetails } from "./js/desk-dialogs.js";
import { DeskPage } from "./js/desk-page.js";
import { installDemoRouter, DEMO_MODEL_PATH, DEMO_STEPS } from "./js/demo-model.js";
import { AgentRelay } from "./js/agent-relay.js";
import { DeskUI } from "./js/app.js";
import { DemoPlayer, chipsLabel } from "./js/demo-player.js";
import { savedSetupName, useDemoInThisTab, leaveDemoInThisTab, demoOverrideActive, DEMO_FLAG } from "./js/model-mode.js";
import { el, clear } from "./js/render.js";
import { modelPlan } from "./js/model-fallback.js";

export const GREETING = "I can tell you which receipts can't go into this claim and why, ask the QR Receipt Check site what a check means, and exclude, recategorise or finalise when you ask. You confirm every change.";

let relay = null;
const $ = (id) => document.getElementById(id);

export const mount = new AssistantMount({
  greeting: GREETING,
  dialogs: DIALOGS,
  reviewDetails,
  slyData: () => DeskPage.page.slyData(),
  onConsentAsked: (info) => (relay ? relay.consentAsked(info) : AssistantMount.focusConsentCard()),
  onConsentDecided: (info, decision) => relay?.consentDecided(info, decision),
  onReviewAsked: (items) => relay?.reviewAsked(items),
  onReviewDecided: (confirmed) => relay?.reviewDecided(confirmed),
  onAnswer: (text) => relay?.setAnswer(text),
  // D-2: under a provider limit in the chat, the demo is one click away.
  onUseDemo: () => $("mode-demo").click(),
  // After a dialog or the gate, keep the visitor where they were: not the chat box far below.
  focusAfterDecision: () => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const target = document.querySelector("#relay .consent summary") || document.querySelector("#relay .consent .gate-title") || $("relay-h");
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  },
});

const turnActive = () => document.querySelector("#agent-app .ns-inputbar")?.dataset.turnActive === "true";

/** "Stays on this side" for the consent gate, from this page's own data. */
function stays(engine) {
  const page = DeskPage.page;
  const sly = page.slyData();
  const out = [];
  out.push(sly.claimant_name || sly.employee_id ? "Your name, employee ID" : "Your name, employee ID (none entered)");
  if (engine.mockLLM) out.push("An API key (none in the demo)");
  else out.push(`Your API key (only to ${hostOf(engine.top?.llm?.baseUrl) || "your provider"})`);
  const others = Math.max(0, page.receipts.length - 1);
  if (others) out.push(`Other ${others} receipt${others === 1 ? "" : "s"}, amounts`);
  return out;
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

function openSettings() {
  const wrap = $("settings-wrap");
  wrap.hidden = false;
  const details = wrap.querySelector("details.ns-settings");
  if (details) details.open = true;
  $("mode-mine").setAttribute("aria-expanded", "true");
  wrap.scrollIntoView?.({ block: "start", behavior: "smooth" });
  setTimeout(() => (wrap.querySelector("#ns-connect-openrouter") || wrap.querySelector("summary"))?.focus({ preventScroll: true }), 300);
}

function confirmReload(content) {
  return new Promise((resolve) => AssistantMount.openDialog({ exact: "Nothing is sent anywhere. The page reloads in this tab.", ...content }, resolve));
}

/** Demo / My model (SPIKE-DEMO-MODE risk 2): nothing saved is ever deleted by this switch. */
function setUpModeSwitch(engine) {
  const demo = !!engine?.mockLLM;
  const saved = savedSetupName();
  if (!demo && demoOverrideActive()) {
    try { sessionStorage.removeItem(DEMO_FLAG); } catch { /* nothing */ }
  }
  $("mode-demo").setAttribute("aria-pressed", String(demo));
  $("mode-mine").setAttribute("aria-pressed", String(!demo));
  $("mode-demo").addEventListener("click", async () => {
    if (demo) {
      $("settings-wrap").hidden = true;
      $("mode-mine").setAttribute("aria-expanded", "false");
      return;
    }
    const ok = await confirmReload({
      title: "Use the scripted demo in this tab?",
      sentence: saved
        ? `Your AI setup “${saved}” stays saved in this browser. This tab uses the scripted demo (no key, no AI) until you choose My model again.`
        : "This tab will use the scripted demo (no key, no AI). Your key is only in this tab (it was not saved in this browser), so it is removed from this tab now. To use it again, paste it in My model.",
      details: { "Saved AI setup": saved || "none", "Key in this tab": saved ? "not used while the demo runs" : "removed", "This tab": "scripted demo", "Receipts": "the sample receipts reload; others are not kept" },
      confirm: "Use the demo",
      decline: "Keep my model",
    });
    if (ok && useDemoInThisTab()) location.reload();
  });
  $("mode-mine").addEventListener("click", async () => {
    if (!demo) {
      openSettings();
      return;
    }
    if (demoOverrideActive() && saved) {
      const ok = await confirmReload({
        title: `Switch back to “${saved}”?`,
        sentence: "This tab goes back to your saved AI setup. Your messages and the claim data the assistant reads then go to that provider.",
        details: { "AI setup": saved, "Receipts": "the sample receipts reload; others are not kept" },
        confirm: "Use my model",
        decline: "Stay in the demo",
      });
      if (ok && leaveDemoInThisTab()) location.reload();
      return;
    }
    openSettings();
  });
  return { demo, saved };
}

/** Open the runtime's own Developer trace (raw events, provider answers included). */
function openRawTrace() {
  document.querySelector("#ns-devtoggle")?.click();
  $("assistant").scrollIntoView?.({ block: "start", behavior: "smooth" });
}

function renderModelLine(engine, mode) {
  const line = $("model-line");
  clear(line);
  if (!engine) {
    line.append("The assistant did not load. Everything else on this page works without it.");
    return;
  }
  if (mode.demo) {
    line.append(el("span", { class: "tag scripted", text: "scripted" }), " Model: scripted demo, no AI, no key",
      mode.saved && demoOverrideActive() ? ` · your saved setup “${mode.saved}” is kept` : "", " · ");
    line.append(el("button", { type: "button", class: "link-button", onclick: () => $("mode-mine").click(), text: "Use your own model" }));
  } else {
    const model = engine.modelOverride || engine.top?.network?.config?.llm_config?.model_name || "your model";
    const plan = modelPlan(engine.top?.llm?.baseUrl, model, { mock: engine.mockLLM });
    line.append(` Model: ${model} via ${hostOf(engine.top?.llm?.baseUrl) || "your provider"}`);
    if (plan.length > 1) {
      line.append(el("span", {
        class: "fallbacks", title: `If it is busy, the page asks next: ${plan.slice(1).join(", ")}. The model that answers is named here.`,
        text: `, then ${plan.length - 1} free fallback${plan.length === 2 ? "" : "s"} if busy`,
      }));
    }
    line.append(el("span", { id: "model-answered", "aria-live": "polite" }), " · ",
      el("button", { type: "button", class: "link-button", onclick: () => { $("assistant").scrollIntoView?.({ block: "start", behavior: "smooth" }); setTimeout(() => document.querySelector("#ns-input")?.focus({ preventScroll: true }), 300); }, text: "Ask anything in the chat ↓" }), " · ");
    line.append(el("button", { type: "button", class: "link-button", onclick: () => $("mode-demo").click(), text: "Use the demo" }));
  }
  line.append(" · ", el("button", { type: "button", class: "link-button", onclick: openRawTrace, text: "View raw trace" }));
}

function setUpChips(player, engine, demo = true) {
  const box = $("demo-chips");
  clear(box);
  box.setAttribute("aria-label", chipsLabel(demo));
  // Built once and updated in place, so a chip keeps keyboard focus while the turn runs.
  const buttons = DEMO_STEPS.map((step) => {
    const button = el("button", {
      type: "button", class: "chip", title: step.question, "data-step": step.id,
      onclick: async () => {
        if (!DeskPage.page.receipts.length && !(await DeskUI.loadSamples({ confirm: false }))) return;
        player.ask(step.id);
        draw();
      },
      text: step.label,
    });
    box.append(button);
    return [step, button];
  });
  const draw = () => {
    const next = player.next();
    const running = turnActive() || relay?.model.status === "running";
    for (const [step, button] of buttons) {
      const failed = player.failed?.has(step.id) && !player.done.has(step.id);
      button.className = `chip${next?.id === step.id ? " next" : ""}${player.done.has(step.id) ? " done" : ""}${failed ? " failed" : ""}`;
      button.title = failed ? `${step.question} (the last try failed: ask again)` : step.question;
      // A final claim takes no more changes: the exclude and finalise questions are off.
      button.disabled = !engine || running || (!!DeskPage.page.final && ["remove", "exclude", "finalise"].includes(step.id));
    }
  };
  draw();
  return draw;
}

if (typeof window !== "undefined") {
  const base = new URL("./", import.meta.url).href;
  // Demo · no key: the manifest's default router (llm_router.base_url, mock) answers here.
  // A visitor key makes the runtime use byok_router instead, so this is never called then.
  installDemoRouter(new URL(DEMO_MODEL_PATH, base).href, { delayMs: 450 });
  const peerUrl = $("checker-link").href;
  $("lane-desk-origin").textContent = location.host;
  $("lane-peer-origin").textContent = hostOf(peerUrl);
  const engine = await mount.start(base);
  const mode = setUpModeSwitch(engine);
  DeskUI.mock = mode.demo;
  if (!mode.demo) {
    $("play-label").textContent = "Play the tour on your model";
    $("play-note").textContent = "Your model answers · you approve every hand-off";
  }
  const player = new DemoPlayer({
    mount,
    // Replacing the sample pack with itself asks nothing; your own receipts or a final claim are confirmed first.
    loadSamples: () => DeskUI.loadSamples({ confirm: DeskUI.hasOwnReceipts() || !!DeskPage.page.final }),
    say: (text) => DeskUI.say(text),
    select: (id) => DeskUI.select(id),
    busy: turnActive,
  });
  let drawChips = () => {};
  if (engine) {
    let lastSig = "";
    let lastStatus = "idle";
    relay = new AgentRelay($("relay"), {
      ownHost: location.host,
      peerName: (host) => (host === hostOf(peerUrl) ? "QR Receipt Check" : host),
      peerLabel: "QR Receipt Check",
      onViewTrace: openRawTrace,
      stays: () => stays(engine),
      staysShort: () => {
        const n = Math.max(0, DeskPage.page.receipts.length - 1);
        return `name, ID, ${engine.mockLLM ? "no key" : "key"}, ${n} receipt${n === 1 ? "" : "s"}`;
      },
      onReadAnswer: () => {
        const answers = document.querySelectorAll("#ns-msgs .ns-msg.bot:not(.ns-turn-status)");
        const last = answers[answers.length - 1];
        (last || $("assistant")).scrollIntoView?.({ block: "center", behavior: "smooth" });
        if (last) {
          last.tabIndex = -1;
          last.focus({ preventScroll: true });
        }
      },
      receiptForQr: (qr) => DeskPage.page.receipts.find((r) => r.payload === qr)?.id ?? null,
      answerConsent: (decision, event) => mount.answerConsent(decision, event),
      standingGrant: (host) => AssistantMount.hasAlways(engine, host),
      revoke: (host) => {
        const done = AssistantMount.revokeAlways(engine, host);
        DeskUI.say(done ? `Always allow for ${host} revoked: the next hand-off asks you again.` : `There was no standing permission for ${host}.`);
        return done;
      },
      onRefused: (text) => DeskUI.say(text),
      onShowReceipt: (id) => { DeskUI.select(id); DeskUI.ring(id); },
      onChange: (model) => {
        DeskUI.mock = mode.demo || model.mock;
        const note = model.receiptId !== null ? model.peerNotes.get(model.receiptId) : null;
        // Item 6: while the gate or a dialog waits about receipt N, the centre shows receipt N
        // and its row is outlined amber.
        const waiting = model.consent?.state === "pending" || model.steps.some((s) => s.kind === "review" && s.state === "pending");
        DeskUI.pendingId = waiting ? model.receiptId : null;
        const sig = `${model.status}|${model.consent?.state || ""}|${model.receiptId}|${note?.state || ""}|${note?.text?.length || 0}|${DeskUI.pendingId}`;
        if (sig !== lastSig) {
          lastSig = sig;
          if (DeskUI.pendingId !== null && DeskPage.page.receipts.some((r) => r.id === DeskUI.pendingId)) DeskUI.select(DeskUI.pendingId);
          else DeskUI.render();
        }
        if (lastStatus === "running" && model.status === "done" && model.receiptId !== null && DeskPage.page.receipts.some((r) => r.id === model.receiptId)) {
          DeskUI.select(model.receiptId);
          DeskUI.ring(model.receiptId);
        }
        // D-4: the tour moves on only after an answered turn.
        if (lastStatus === "running" && (model.status === "done" || model.status === "error")) player.settle(model.status === "done");
        const answered = $("model-answered");
        if (answered) {
          const text = model.answeredLine();
          const shown = text ? ` · ${text}` : "";
          if (model.status !== "running" && answered.textContent !== shown) answered.textContent = shown;
        }
        lastStatus = model.status;
        drawChips();
      },
    });
    DeskUI.peerNoteFor = (id) => relay.model.peerNotes.get(id) || null;
    // A new or own claim starts with an empty relay (ghost lanes), not the last turn.
    DeskUI.onReset = () => {
      relay.model.reset();
      relay.model.peerNotes.clear();
      relay.changed();
    };
    relay.attach(engine.trace);
    drawChips = setUpChips(player, engine, mode.demo);
    // The chips follow the chat's busy state (a turn started from the chat box, too).
    const bar = document.querySelector("#agent-app .ns-inputbar");
    if (bar) new MutationObserver(() => drawChips()).observe(bar, { attributes: true, attributeFilter: ["data-turn-active"] });
  } else {
    setUpChips(player, null, mode.demo);
  }
  renderModelLine(engine, mode);
  $("play-demo").addEventListener("click", async () => {
    if (window.matchMedia?.("(max-width: 760px)").matches) $("relay").scrollIntoView?.({ block: "start", behavior: "smooth" });
    await player.play();
    drawChips();
  });
}
