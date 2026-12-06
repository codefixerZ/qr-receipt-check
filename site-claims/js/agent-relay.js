// Agent relay, the picture half (UI-REVIEW-2 §3.3): two lanes, one per website, in the
// site's colour, with the consent gate between them. The data comes from RelayModel
// (js/relay-model.js), which reads only the runtime's own trace and the consent and
// confirmation hooks in assistant-mount.js. No runtime file is changed.
//
// While the gate waits, the card here has its own Allow once / Always allow / Decline
// buttons. They answer the runtime's own consent card (engine.onConsent), and only for a
// real click by the visitor (AssistantMount.answerConsent checks event.isTrusted).
import { el, clear } from "./render.js";
import { RelayModel } from "./relay-model.js";

const SHIELD = "M7 1l5 2v4c0 3-2.2 5.2-5 6-2.8-.8-5-3-5-6V3z";

function svgIcon(path, size = 14) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("viewBox", "0 0 14 14");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", path);
  p.setAttribute("fill", "currentColor");
  svg.append(p);
  return svg;
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
}

export class AgentRelay {
  /**
   * :param container: The relay panel (section#relay).
   * :param options: {ownHost, peerHost, peerName, stays() -> string[], receiptForQr(qr),
   *   answerConsent(decision, event) -> bool, onShowReceipt(id), onChange(model),
   *   peerLabel, onViewTrace() opens the runtime's Developer trace}.
   */
  constructor(container, options = {}) {
    this.el = container;
    this.options = options;
    this.model = new RelayModel({
      ownHost: options.ownHost,
      peerName: options.peerName || ((h) => h),
      peerLabel: options.peerLabel || "the other site",
      standingGrant: (host) => !!options.standingGrant?.(host),
      gateContext: () => ({ stays: options.stays?.() || [], staysShort: options.staysShort?.() || "", receiptForQr: options.receiptForQr || (() => null) }),
    });
    this.track = container.querySelector(".track");
    this.metaEl = container.querySelector(".relay-meta");
    this.items = new Map();
    this.sigs = new WeakMap();
    this.render();
  }

  /** Subscribe to a TraceBus. */
  attach(trace) {
    trace.addEventListener("event", (e) => {
      if (this.model.onEvent(e.detail)) this.changed();
    });
  }

  changed() {
    this.render();
    this.options.onChange?.(this.model);
  }

  consentAsked(info) {
    this.model.consentAsked(info, this.options.stays?.() || [], this.options.receiptForQr || (() => null), this.options.staysShort?.() || "");
    this.changed();
    // Bring the gate into view and give it focus, so a keyboard user lands on the choice.
    const gate = this.track.querySelector(".consent .gate-title");
    if (gate) {
      gate.tabIndex = -1;
      gate.scrollIntoView?.({ block: "nearest" });
      const active = document.activeElement;
      if (!active || active === document.body || active.closest?.("#relay, #agent-app, .hero")) gate.focus({ preventScroll: true });
    }
  }

  consentDecided(info, decision) {
    const hadFocus = !!document.activeElement?.closest?.("#relay li.consent");
    this.model.consentDecided(info, decision);
    this.changed();
    // The gate's buttons are gone: keep focus on the gate (not the chat box far below).
    const gate = this.track.querySelector(".consent summary") || this.track.querySelector(".consent .gate-title");
    if (gate && (hadFocus || document.activeElement === document.body)) {
      gate.tabIndex = -1;
      gate.focus({ preventScroll: true });
    }
  }

  reviewAsked(items) {
    this.model.reviewAsked(items);
    this.changed();
  }

  reviewDecided(confirmed) {
    this.model.reviewDecided(confirmed);
    this.changed();
  }

  setAnswer(text) {
    this.model.setAnswer(text);
    this.changed();
  }

  render() {
    const m = this.model;
    const meta = m.meta();
    if (!m.steps.length) {
      this.metaEl.textContent = "";
      this.el.classList.remove("declined", "running");
      this.track.classList.add("empty");
      this.items.clear();
      clear(this.track);
      this.track.append(el("li", { class: "ghost" },
        el("p", { class: "ghost-text", text: "Ask a question to see the agents work. Nothing leaves this tab until you allow it." })));
      return;
    }
    this.track.classList.remove("empty");
    this.track.querySelector(".ghost")?.remove();
    const parts = [`${meta.steps} steps`, `${meta.consents} consent${meta.consents === 1 ? "" : "s"}`];
    if (m.status !== "running" && m.durationMs) parts.push(seconds(meta.activeMs));
    this.metaEl.textContent = parts.join(" · ");
    this.metaEl.title = meta.waitMs >= 500 ? `The agents worked ${seconds(meta.activeMs)}; ${seconds(meta.waitMs)} was the time the gate or a dialog waited for you.` : "";
    this.el.classList.toggle("running", m.status === "running");
    this.el.classList.toggle("declined", m.consent?.state === "declined");
    const seen = new Set();
    let fresh = 0;
    for (const step of m.steps) {
      seen.add(step.id);
      let li = this.items.get(step.id);
      const isNew = !li;
      if (isNew) {
        li = el("li", {});
        this.items.set(step.id, li);
        li.classList.add("enter");
        li.style.animationDelay = `${Math.min(fresh, 4) * 120}ms`;
        fresh += 1;
      }
      const sig = JSON.stringify([step, step.kind === "consent" ? this.model.consent : null, step.kind === "answer" ? this.model.receiptId : null]);
      if (this.sigs.get(li) !== sig) {
        this.sigs.set(li, sig);
        this.fill(li, step);
      }
      if (isNew) this.track.append(li);
    }
    for (const [id, li] of this.items) {
      if (!seen.has(id)) {
        li.remove();
        this.items.delete(id);
      }
    }
    // Keep the newest card in view (item 3d). When everything fits, nothing scrolls and "You" stays on top.
    if (this.track.scrollHeight > this.track.clientHeight) this.track.scrollTop = this.track.scrollHeight;
  }

  /** Draw one step into its list item. */
  fill(li, step) {
    const keep = li.classList.contains("enter") ? " enter" : "";
    clear(li);
    if (step.kind === "consent") {
      li.className = `consent state-${this.model.consent?.state || "pending"}${keep}`;
      this.fillConsent(li);
      return;
    }
    li.className = `step${keep}`;
    const side = step.lane === "peer" ? "r" : "l";
    const card = el("div", { class: `ev ${side} k-${step.kind}` });
    const label = step.kind === "you" ? "You"
      : step.kind === "answer" ? `Answer${step.cites?.length ? ` · cites ${step.cites.join(", ")}` : ""}`
        : step.title;
    card.append(el("span", { class: "k", text: label }));
    if (step.kind === "agent") {
      if (step.calls.length) {
        const ul = el("ul", { class: "calls" });
        for (const c of step.calls) {
          ul.append(el("li", {},
            el("code", { text: c.name }),
            c.receipt !== null ? ` receipt ${c.receipt}` : "",
            c.result ? ` → ${c.result}` : c.status === "running" ? " …" : ""));
        }
        card.append(ul);
      }
      // "Runs in your tab" says nothing new under a list of this site's own actions.
      if (step.text && !(step.lane === "desk" && step.calls.length)) card.append(el("span", { class: "sub", text: step.text }));
    } else if (step.kind === "answer") {
      // Three lines, then the full answer in the chat (item 3b).
      card.append(el("p", { class: "ans-text", dir: "auto", text: step.text }));
      const links = el("span", { class: "ans-links" },
        el("button", { type: "button", class: "link-button", onclick: () => this.options.onReadAnswer?.(), text: "Read full answer ↓" }));
      const id = this.model.receiptId;
      if (id !== null && this.options.onShowReceipt) {
        links.append(el("button", { type: "button", class: "link-button show-receipt", onclick: () => this.options.onShowReceipt(id), text: `Show receipt ${id}` }));
      }
      card.append(links);
    } else if (step.kind === "review") {
      card.classList.add(`review-${step.state}`);
      card.append(el("span", { class: "sub", text: step.text }));
    } else {
      card.append(el("span", { class: "sub", dir: "auto", text: step.text || "" }));
      // D-1: the short reason here; the provider's raw answer is in the runtime's own trace.
      if (step.rawTrace && this.options.onViewTrace) {
        card.append(el("span", { class: "ans-links" },
          el("button", { type: "button", class: "link-button", onclick: () => this.options.onViewTrace(), text: "View raw trace" })));
      }
    }
    if (step.cross === "out") li.append(el("span", { class: "gate-x lr", "aria-label": "crossed to the other site", text: "→" }));
    if (step.kind === "answer" && step.back) li.append(el("span", { class: "gate-x rl", "aria-label": "answer came back", text: "←" }));
    li.append(card);
  }

  fillConsent(li) {
    const c = this.model.consent;
    if (!c) return;
    const waited = c.decidedAt ? seconds(c.decidedAt - c.askedAt) : "";
    const cols = () => el("div", { class: "cols" },
      el("div", { class: "col go" }, el("span", { class: "k", text: "Crosses the gate" }),
        el("ul", {}, ...c.crosses.map((t) => el("li", { dir: "auto", text: t })))),
      el("div", { class: "col stay" }, el("span", { class: "k", text: "Stays on this side" }),
        el("ul", {}, ...c.stays.map((t) => el("li", { text: t })))));
    const exact = () => el("details", { class: "exact" },
      el("summary", { text: `Exact text that crosses (${c.bytes} bytes)` }),
      el("pre", { dir: "auto", text: c.requestText }));
    li.setAttribute("aria-label", `Consent: contact ${c.peerLabel}`);
    if (c.state !== "pending") {
      // Decided: one line (UI-REVIEW-SPLUS-R1 item 3a); the full lists stay one click away.
      // "standing": no card this time, because the visitor chose Always allow earlier (QA S-01).
      const crossed = `${c.bytes} B crossed${c.staysShort ? ` · ${c.staysShort} stayed` : ""}`;
      const line = c.state === "declined" ? `✕ Declined · ${waited} · nothing crossed`
        : c.state === "standing" ? `✓ Allowed earlier (Always allow, until reload) · ${crossed}`
          : `✓ Allowed ${c.state === "always" ? "until reload" : "once"} · ${waited} · ${crossed}`;
      li.append(el("details", { class: "gate-line" },
        el("summary", { "aria-label": `${line}. Gate to ${c.peerOrigin}: show what crossed and what stayed` },
          svgIcon(SHIELD),
          el("span", { class: `gate-text ${c.state === "declined" ? "no" : "ok"}` }, line, " ", el("span", { class: "more", "aria-hidden": "true", text: "details" }))),
        cols(), exact()));
      if (c.state === "always" || c.state === "standing") {
        // A standing permission can be taken back here; the next hand-off then asks again.
        li.append(c.revoked
          ? el("p", { class: "revoked", text: `Always allow revoked: the next hand-off to ${c.peerOrigin} asks you again.` })
          : el("button", {
            type: "button", class: "link-button revoke", "aria-label": `Revoke Always allow for ${c.peerOrigin}`,
            onclick: () => {
              if (this.options.revoke?.(c.peerOrigin)) {
                this.model.revoked();
                this.changed();
              }
            },
            text: "Revoke",
          }));
      }
      return;
    }
    li.append(el("div", { class: "hd" },
      svgIcon(SHIELD),
      el("span", { class: "gate-title", text: `Contact ${c.peerOrigin}?` }),
      el("span", { class: "badge wait", text: "Waiting for you" })));
    li.append(el("p", { class: "who", text: `${c.peerLabel} is another website. It gets only what crosses, and only if you allow it.` }), cols(), exact());
    const answer = (decision) => (event) => {
      if (!this.options.answerConsent?.(decision, event)) {
        this.options.onRefused?.("Use your mouse, keyboard or touch to answer: only a real click opens the gate.");
      }
    };
    li.append(el("div", { class: "gate-actions" },
      el("button", { type: "button", class: "allow", onclick: answer("allow"), text: "Allow once" }),
      el("button", { type: "button", class: "always", onclick: answer("always"), text: "Always allow" }),
      el("button", { type: "button", class: "decline", onclick: answer("decline"), text: "Decline" })));
  }
}
