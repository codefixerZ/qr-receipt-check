// Mounts the agent runtime in a page's assistant section. Adapted from the agentify-website
// skill's templates/site.js (Apache-2.0, cognizant-ai-labs/agentic-web @ c670081), made
// configurable so both sites share it. Source: agenticweb-app/shared/assistant-mount.js.
//
// What it adds over the runtime:
//  - this site's own confirmation dialog for each irreversible action, with readable
//    details and the exact call, and the site's own read-only check first (refusal = no dialog);
//  - the consent card gets focus and a name for screen readers;
//  - an optional hook that adds private context (sly_data) to each chat turn;
//  - a readable hint under provider rate-limit errors, by cause: the free model's provider is
//    busy for everyone, or the visitor's own daily or per-minute limit (QA-REALMODEL D-2);
//  - free-model fallback on openrouter.ai and one short sentence for any provider HTTP error
//    instead of the raw JSON (model-fallback.js; QA-REALMODEL D-1);
//  - after a failed turn, the agents box says it failed instead of "Done" (D-3);
//  - a visible answer when an agent stops at its step limit (the runtime returns "") (QA-07);
//  - a time limit on fetches of other sites' agent files, so a peer that never answers
//    fails the call instead of hanging the chat (QA-08, NF-17);
//  - clear labels for the AI settings fields, and the free OpenRouter option first (QA-13, QA-20).
// The page keeps working when the runtime fails to load.
import { installModelFallback, errorKind, adviceText } from "./model-fallback.js";

/** A peer's public files must arrive within this time, or the call fails (NF-17: 60 s). */
export const PEER_FETCH_TIMEOUT_MS = 30000;

export const STEP_LIMIT_TEXT = "I stopped at my step limit before I could finish an answer. Nothing more will run for this message; if you confirmed a change, check the page. Try asking again, more simply.";
export const DEMO_STATUS_TEXT = "Demo · no key: a script plays the AI model, so the answers are worded in advance. The consent card, the visit to QR Receipt Check and its checks are real. To ask anything, choose My model at the top.";
/** The runtime's busy text comes from its travel-site template (runtime/ui.js); say what happens here. */
export const TEMPLATE_STATUS = Object.freeze({ "Planning your trip…": "Working on your question…", "Done — see your answer on the left.": "Done: the answer is in the chat." });
export const UNTRUSTED_CLICK_TEXT = "Ignored a click on the consent card that did not come from the visitor.";
export const DEMO_BADGE_TEXT = "Demo · scripted model, no key";
export const EMPTY_ANSWER_TEXT = "The AI model returned an empty answer. Try asking again, or choose another model in AI model settings.";
/** The agents box after a turn that failed (the runtime says "Done" whatever the outcome). */
export const FAILED_STATUS_TEXT = "Stopped: the turn failed. The reason is in the chat.";
/** A chat message that is a provider limit or provider failure (gets the advice line). */
export const PROVIDER_LIMIT_RE = /\b429\b|rate.?limit|too many requests|quota|busy at its provider|down or overloaded/i;

export class AssistantMount {
  /**
   * :param config: {greeting, dialogs: {action: {title, sentence, confirm, decline}},
   *   reviewDetails(action, args) -> details | {refusal}, slyData() -> object | undefined}.
   */
  constructor(config) {
    this.config = { dialogs: {}, reviewDetails: () => ({}), ...config };
    this.engine = null;
  }

  /**
   * Boot the runtime and report the result in #assistant-status.
   *
   * :param siteBase: The folder that holds agent-manifest.json.
   * :return: The engine, or null when boot failed.
   */
  async start(siteBase) {
    const status = document.querySelector("#assistant-status");
    AssistantMount.guardPeerFetch(new URL(siteBase).origin);
    try {
      const { boot } = await import(new URL("runtime/index.js", siteBase).href);
      // The same module instance the runtime's engine uses (same URL), so its model calls
      // get the free-model fallback and readable errors. No runtime file is changed.
      const { LlmClient } = await import(new URL("runtime/llm.js", siteBase).href);
      this.fallback = installModelFallback(LlmClient, { onAnswer: (answer) => this.config.onModelAnswer?.(answer) });
      const booted = await boot("#agent-app", {
        originUrl: siteBase,
        sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
      });
      const engine = booted.engine;
      this.engine = engine;
      this.defaultReview = engine.onActionConfirm;
      engine.onActionConfirm = this.review.bind(this);
      this.defaultConsent = engine.onConsent;
      this.boundConsent = this.consent.bind(this);
      engine.onConsent = this.boundConsent;
      this.guardConsentClicks();
      if (typeof this.config.slyData === "function") this.wrapTurns(engine);
      AssistantMount.wrapStepLimit(engine, (text) => this.config.onAnswer?.(text));
      AssistantMount.watchTurnOutcome(engine);
      AssistantMount.fixTemplateCopy();
      AssistantMount.polishSettings();
      this.watchProviderErrors();
      AssistantMount.forgetTabKeyOnDelete(engine);
      const needsKey = !engine.mockLLM && (!engine.byokKey || engine.byokKey === "demo");
      status.textContent = engine.mockLLM ? DEMO_STATUS_TEXT : needsKey
        ? "The assistant needs an AI model. Add one in AI model settings below (free options are listed there). Everything else on this page works without it."
        : "Assistant connected to this page.";
      if (engine.mockLLM) AssistantMount.labelDemoBadge();
      if (!needsKey) this.greet();
      else AssistantMount.freeFirstSetupMessage();
      return engine;
    } catch (error) {
      status.textContent = "The assistant could not load. You can still use the page directly.";
      console.error("Assistant startup failed", error);
      return null;
    }
  }

  /**
   * Add this page's private context to every chat turn the UI starts. The runtime keeps
   * sly_data in this page: it never goes into a prompt, and a partner network starts with
   * none (runtime/runner.js, dispatchToolCall).
   */
  wrapTurns(engine) {
    const original = engine.streamTurn.bind(engine);
    const extra = this.config.slyData;
    engine.streamTurn = (text, options = {}) => original(text, {
      ...options,
      slyData: { ...(options.slyData || {}), ...(extra() || {}) },
    });
  }

  /**
   * QA-07: when an agent uses up max_steps the runtime returns an empty answer and the chat
   * shows nothing. Replace an empty, presentation-free answer with a plain message.
   */
  static wrapStepLimit(engine, onAnswer = null) {
    const original = engine.runTurn.bind(engine);
    engine.runTurn = async (...args) => {
      const from = engine.trace?.events?.length ?? 0;
      const result = await original(...args);
      if (result && !String(result.text ?? "").trim() && !result.presentation) {
        result.text = AssistantMount.hitStepLimit(engine, from) ? STEP_LIMIT_TEXT : EMPTY_ANSWER_TEXT;
      }
      try {
        if (result) onAnswer?.(String(result.text ?? ""));
      } catch (error) {
        console.error("Answer hook failed", error);
      }
      return result;
    };
  }

  /**
   * True only in a browser page whose runtime consent card is in place and wrapped by this
   * mount. A bare Engine allows every peer when it has no onConsent hook (headless), so
   * nothing that drives the chat may run without this.
   */
  consentHookInstalled() {
    return !!(this.engine && typeof this.defaultConsent === "function" && this.engine.onConsent === this.boundConsent
      && typeof document !== "undefined" && document.querySelector("#ns-msgs"));
  }

  /**
   * Whether a click may answer the consent card: only one the browser marks as the
   * visitor's own (isTrusted), or one this page forwards from such a click.
   */
  static consentClickAllowed(event, forwarding = false) {
    return !!(event && (event.isTrusted === true || forwarding === true));
  }

  /**
   * Stop scripted clicks on the runtime's consent buttons (capture phase, before the
   * runtime's own listener). A real click, or the relay's buttons forwarding a real
   * click, still goes through.
   */
  guardConsentClicks() {
    if (typeof document === "undefined" || this.consentGuard) return;
    this.consentGuard = (event) => {
      if (!event.target?.closest?.(".ns-consent-actions button")) return;
      if (AssistantMount.consentClickAllowed(event, this.forwarding)) return;
      event.stopImmediatePropagation();
      event.preventDefault();
      console.warn(UNTRUSTED_CLICK_TEXT);
    };
    document.addEventListener("click", this.consentGuard, true);
  }

  /**
   * Answer the waiting consent card from another control on the page (the relay's gate).
   * Only for a real click: the decision still goes through the runtime card's own button.
   *
   * :param decision: "allow" | "always" | "decline".
   * :param event: The click event on the page's control.
   * :return: True when the card was answered.
   */
  answerConsent(decision, event) {
    if (!AssistantMount.consentClickAllowed(event)) return false;
    if (!["allow", "always", "decline"].includes(decision)) return false;
    const cards = document.querySelectorAll("#ns-msgs .ns-consent .ns-consent-actions");
    const button = cards[cards.length - 1]?.querySelector(`button[data-d="${decision}"]`);
    if (!button) return false;
    this.forwarding = true;
    try {
      button.click();
    } finally {
      this.forwarding = false;
    }
    return true;
  }

  /**
   * Take back an "Always allow": the runtime keeps it in engine.consent (per host, until
   * reload) and then crosses without asking. Deleting it makes the next hand-off ask again.
   *
   * :return: True when a standing permission was removed.
   */
  static revokeAlways(engine, host) {
    const map = engine?.consent;
    if (!map || typeof map.get !== "function" || map.get(host) !== "always") return false;
    map.delete(host);
    return true;
  }

  /** True when the visitor chose "Always allow" for this host earlier in this page. */
  static hasAlways(engine, host) {
    return engine?.consent?.get?.(host) === "always";
  }

  /** Replace the runtime's leftover template status text (UI-REVIEW-2 problem 10). */
  static fixTemplateCopy() {
    const root = document.querySelector("#agent-app");
    if (!root || typeof MutationObserver !== "function") return;
    const fix = () => {
      for (const node of root.querySelectorAll("#ns-status-text, .ns-turn-status-text")) {
        const better = AssistantMount.statusFor(node.textContent, AssistantMount.lastTurnFailed);
        if (better) node.textContent = better;
      }
    };
    fix();
    new MutationObserver(fix).observe(root, { childList: true, subtree: true, characterData: true });
  }

  /**
   * The site's words for a runtime status text, or null to keep it. The runtime's "Done"
   * text comes at the end of every turn, failed or not (QA-REALMODEL D-3).
   */
  static statusFor(text, failed = false) {
    if (failed && text === "Done — see your answer on the left.") return FAILED_STATUS_TEXT;
    return TEMPLATE_STATUS[text] || null;
  }

  /**
   * D-3: when a turn fails, the agents box ("Agents working for you") says so, and this
   * site's agent is not marked done. The runtime's trace listener runs first (it was added
   * at boot), so this overrides its "Done" text for the same event.
   */
  static watchTurnOutcome(engine) {
    if (!engine?.trace || typeof document === "undefined") return;
    engine.trace.addEventListener("event", (e) => {
      const ev = e.detail;
      if (ev?.kind !== "run") return;
      if (ev.phase === "start") AssistantMount.lastTurnFailed = false;
      if (ev.phase !== "end") return;
      AssistantMount.lastTurnFailed = ev.status === "error";
      if (AssistantMount.lastTurnFailed) AssistantMount.markTurnFailed(document.querySelector("#agent-app"));
    });
  }

  /** Put the failed state on the runtime's agents box (status line and this site's node). */
  static markTurnFailed(root) {
    if (!root) return;
    const text = root.querySelector("#ns-status-text");
    if (text) text.textContent = FAILED_STATUS_TEXT;
    // The first node is this site's own agent (ui.js adds it first).
    const local = root.querySelector("#ns-anodes .ns-anode");
    if (local && !local.classList.contains("active")) {
      local.classList.remove("done");
      local.classList.add("failed");
      local.querySelector(".ns-adot")?.setAttribute("title", "failed");
    }
  }

  /**
   * Whether the front agent of the turn that started at trace index `from` used all its
   * steps: every step that ends in tool calls leaves at least one tool_result under the
   * agent's span, so fewer results than max_steps means it stopped for another reason
   * (such as an empty reply from the provider).
   */
  static hitStepLimit(engine, from) {
    const events = (engine.trace?.events || []).slice(from);
    const top = events.find((e) => e.kind === "agent" && e.phase === "start" && e.isTopFrontMan);
    if (!top) return false;
    const results = events.filter((e) => e.kind === "tool_result" && e.parent === top.id).length;
    const network = engine.top?.network;
    const spec = network?.getAgentSpec?.(network.findFrontMan());
    const max = spec?.max_steps || network?.config?.max_steps || 12;
    return results >= max;
  }

  /**
   * QA-08: put a time limit on GET requests to other origins (another site's manifest,
   * network and links files, a router's model list). Model calls (POST) are not limited
   * here: a long answer may stream for a while. Same-origin requests are untouched.
   *
   * :param ownOrigin: This page's origin.
   * :param ms: The limit.
   */
  static guardPeerFetch(ownOrigin, ms = PEER_FETCH_TIMEOUT_MS) {
    const target = globalThis;
    if (typeof target.fetch !== "function" || target.fetch.__peerGuard) return;
    const original = target.fetch.bind(target);
    const guarded = (input, init = {}) => {
      let url;
      try {
        url = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url, ownOrigin);
      } catch {
        return original(input, init);
      }
      const method = String(init.method || (typeof input === "object" && input.method) || "GET").toUpperCase();
      if (method !== "GET" || url.origin === ownOrigin || !/^https?:$/.test(url.protocol)) return original(input, init);
      const timer = new AbortController();
      const handle = setTimeout(() => timer.abort(new Error(`${url.host} did not answer within ${Math.round(ms / 1000)} s`)), ms);
      const signal = init.signal ? AbortSignal.any([init.signal, timer.signal]) : timer.signal;
      return original(input, { ...init, signal })
        .catch((error) => {
          if (timer.signal.aborted) throw timer.signal.reason;
          throw error;
        })
        .finally(() => clearTimeout(handle));
    };
    guarded.__peerGuard = true;
    target.fetch = guarded;
  }

  /** QA-13: give every AI settings field a clear name and a placeholder that says what goes in it. */
  static polishSettings() {
    const fields = {
      "#ns-key": ["API key", null],
      "#ns-profile": ["Saved AI setup", null],
      "#ns-profile-name": ["Setup name (optional, only a label for you)", "A name for this setup, e.g. My OpenRouter key"],
      "#ns-model": ["Model name (optional)", "e.g. google/gemma-4-31b-it:free (empty = this site's model)"],
      "#ns-router": ["Provider URL (optional)", "e.g. https://api.groq.com/openai/v1 (empty = OpenRouter)"],
      "#ns-input": ["Message to the assistant", null],
    };
    for (const [selector, [label, placeholder]] of Object.entries(fields)) {
      const input = document.querySelector(selector);
      if (!input) continue;
      input.setAttribute("aria-label", label);
      if (placeholder) input.placeholder = placeholder;
    }
    // QA-20: the free option first. Move "or Connect with OpenRouter" before Otari, and its hint too.
    const openrouter = document.querySelector("#ns-connect-openrouter");
    const otari = document.querySelector("#ns-connect-otari");
    if (openrouter && otari) {
      const orBefore = openrouter.previousElementSibling;
      const otariOr = otari.previousElementSibling;
      // [Save][or][Otari][or][OpenRouter] -> [Save][or][OpenRouter][or][Otari]
      if (otariOr?.classList.contains("ns-or") && orBefore?.classList.contains("ns-or")) {
        otariOr.before(orBefore);
        otariOr.before(openrouter);
      }
      openrouter.textContent = "Connect with OpenRouter (free model)";
      const hints = [...document.querySelectorAll(".ns-start-actions ~ .ns-hint")];
      const orHint = hints.find((h) => /OpenRouter/.test(h.textContent));
      const otHint = hints.find((h) => /Otari/.test(h.textContent));
      if (orHint && otHint) otHint.before(orHint);
    }
  }

  /** QA-20: the first chat line, before a model is set, names the free path first. */
  static freeFirstSetupMessage() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (!first) return;
    const note = document.createElement("p");
    note.className = "small";
    note.textContent = "Free, no card: open ⚙ AI model settings below and choose Connect with OpenRouter (free model, about 50 requests a day). A Google AI Studio or Groq free key also works. Everything else on this page works without AI.";
    first.prepend(note);
  }

  greet() {
    const first = document.querySelector("#ns-msgs .ns-msg.bot");
    if (first && this.config.greeting) first.textContent = this.config.greeting;
  }

  /**
   * Ask the visitor to confirm actions before they run. This page's own actions listed in
   * dialogs get this page's dialog; anything else gets the runtime's dialog.
   */
  async review(items) {
    const dialogs = this.config.dialogs;
    const pageOrigin = new URL(document.URL).origin;
    if (items.length > 1) {
      for (const item of items) {
        if (item.origin === pageOrigin && Object.hasOwn(dialogs, item.action)) {
          throw new Error(`Nothing ran. "${dialogs[item.action].confirm}" needs its own confirmation, so ask the assistant to do that on its own.`);
        }
      }
    }
    let confirmed = false;
    const own = items.length === 1 && items[0].origin === pageOrigin;
    if (own && Object.hasOwn(dialogs, items[0].action)) {
      const content = this.dialogContent(items[0]);
      if (content.refusal) throw new Error(content.refusal);
      this.config.onReviewAsked?.(items);
      confirmed = await new Promise((resolve) => AssistantMount.openDialog(content, resolve));
    } else {
      this.config.onReviewAsked?.(items);
      confirmed = await this.defaultReview(items);
    }
    this.config.onReviewDecided?.(confirmed);
    this.afterDecision();
    return confirmed;
  }

  /** The dialog's words, details and exact call, as plain data (tests check it). */
  dialogContent(item) {
    let details = {};
    try {
      details = this.config.reviewDetails(item.action, item.arguments) || {};
    } catch (error) {
      console.error("Could not add details to the confirmation dialog", error);
    }
    const { refusal, ...shown } = details;
    return {
      ...this.config.dialogs[item.action],
      details: { ...shown, "Site": item.origin },
      refusal,
      exact: `${item.action} on ${item.origin} (${item.effect})\n${JSON.stringify(item.arguments, null, 2)}`,
    };
  }

  async consent(info) {
    const answer = this.defaultConsent(info);
    AssistantMount.labelConsentCard();
    if (this.config.onConsentAsked) this.config.onConsentAsked(info);
    else AssistantMount.focusConsentCard();
    const decision = await answer;
    this.config.onConsentDecided?.(info, decision);
    this.afterDecision();
    return decision;
  }

  /**
   * The runtime's header badge says "MOCK LLM" for the scripted demo router, and rewrites it
   * after every model call. Keep it labelled in this site's words (still saying "scripted").
   */
  static labelDemoBadge() {
    const root = document.querySelector("#agent-app");
    if (!root || typeof MutationObserver !== "function") return;
    const relabel = () => {
      const badge = root.querySelector(".ns-llmbadge.mock");
      if (badge && badge.textContent !== DEMO_BADGE_TEXT) {
        badge.textContent = DEMO_BADGE_TEXT;
        badge.title = "No AI model and no key: a script answers in this tab. Consent, the other site and its checks are real.";
      }
    };
    relabel();
    new MutationObserver(relabel).observe(root, { childList: true, subtree: true, characterData: true });
  }

  /** Give the runtime's latest consent card a role and a name. */
  static labelConsentCard() {
    const cards = document.querySelectorAll("#ns-msgs .ns-consent");
    const card = cards[cards.length - 1];
    const title = card ? card.querySelector(".ns-consent-title") : null;
    if (!title) return null;
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", title.textContent);
    return title;
  }

  static focusConsentCard() {
    const title = AssistantMount.labelConsentCard();
    if (!title) return;
    const active = document.activeElement;
    if (active && active !== document.body && !active.closest("#agent-app")) return;
    title.tabIndex = -1;
    title.focus();
  }

  /**
   * Open the confirmation dialog: a question, a sentence, the details, the exact call
   * under "Technical details", and two buttons named after what they do. Focus starts on
   * the heading, so a stray Enter confirms nothing (AC-30).
   */
  static openDialog(content, resolve) {
    const dialog = document.createElement("dialog");
    dialog.className = "assistant-review";
    dialog.setAttribute("aria-labelledby", "assistant-review-title");
    const heading = document.createElement("h2");
    heading.id = "assistant-review-title";
    heading.textContent = content.title;
    heading.tabIndex = -1;
    heading.autofocus = true;
    const sentence = document.createElement("p");
    sentence.textContent = content.sentence;
    dialog.append(heading, sentence);
    const list = document.createElement("dl");
    for (const [label, value] of Object.entries(content.details)) {
      const term = document.createElement("dt");
      term.textContent = label;
      const description = document.createElement("dd");
      description.textContent = String(value);
      description.dir = "auto";
      list.append(term, description);
    }
    dialog.append(list);
    const exact = document.createElement("details");
    const exactLabel = document.createElement("summary");
    exactLabel.textContent = "Technical details (destination and exact arguments)";
    const exactText = document.createElement("pre");
    exactText.textContent = content.exact;
    exact.append(exactLabel, exactText);
    const confirmButton = document.createElement("button");
    confirmButton.textContent = content.confirm;
    // Only the visitor confirms: a scripted click (isTrusted false) does nothing.
    confirmButton.addEventListener("click", (event) => { if (event.isTrusted) dialog.close("confirm"); });
    const declineButton = document.createElement("button");
    declineButton.className = "assistant-decline";
    declineButton.textContent = content.decline;
    declineButton.addEventListener("click", () => dialog.close("decline"));
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "confirm");
    });
    dialog.append(exact, confirmButton, declineButton);
    document.body.append(dialog);
    dialog.showModal();
    heading.focus();
  }

  /** Where focus goes after a dialog or consent decision: the page's choice, else the chat box. */
  afterDecision() {
    if (typeof this.config.focusAfterDecision === "function") this.config.focusAfterDecision();
    else AssistantMount.keepFocusInChat();
  }

  static keepFocusInChat() {
    if (document.activeElement === document.body || document.activeElement === null) {
      document.querySelector("#ns-input")?.focus();
    }
  }

  /**
   * "Delete setup" removes the saved profile, but the runtime keeps a copy of the key in
   * this tab's sessionStorage until the tab closes (runtime/byok.js). AC-18 asks that a
   * reload shows no key, so also forget the tab's copy and the engine's key.
   */
  static forgetTabKeyOnDelete(engine) {
    document.addEventListener("click", (event) => {
      if (!event.target?.closest?.("#ns-delete-profile")) return;
      setTimeout(() => {
        try {
          for (const name of Object.keys(sessionStorage)) {
            if (name.startsWith("nsweb-byok")) sessionStorage.removeItem(name);
          }
        } catch {
          // Storage may be off; then there is no tab copy either.
        }
        engine.byokKey = "";
        const status = document.querySelector("#assistant-status");
        if (status) status.textContent = "AI setup deleted from this browser. Add one again in AI model settings to use the assistant.";
      }, 0);
    }, true);
  }

  /**
   * Under a provider error that mentions a rate limit, add plain advice (AC-49), by cause:
   * the provider busy for everyone (wait a minute) is not the visitor's daily limit (D-2).
   * With config.onUseDemo, a "Use the demo" button follows (not in the demo itself).
   */
  watchProviderErrors() {
    const msgs = document.querySelector("#ns-msgs");
    if (!msgs || typeof MutationObserver !== "function") return;
    const observer = new MutationObserver(() => {
      for (const msg of msgs.querySelectorAll(".ns-msg:not([data-rate-hint])")) {
        const text = msg.textContent || "";
        if (PROVIDER_LIMIT_RE.test(text)) {
          const kind = errorKind(text);
          msg.setAttribute("data-rate-hint", kind);
          const note = document.createElement("p");
          note.className = "small";
          note.textContent = adviceText(kind);
          if (typeof this.config.onUseDemo === "function" && !this.engine?.mockLLM) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "link-button use-demo";
            button.textContent = "Use the demo";
            button.addEventListener("click", () => this.config.onUseDemo());
            note.append(" ", button);
          }
          msg.append(note);
        }
      }
    });
    observer.observe(msgs, { childList: true, subtree: true, characterData: true });
  }
}
