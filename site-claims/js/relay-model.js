// Agent relay, the data half: turns one assistant turn into steps on two lanes (this site |
// the other site) with the consent gate between them. No DOM, so Node tests feed it the
// real runtime's trace and fail if a field it reads is renamed (tests/relay.test.mjs).
//
// Sources, all from the pinned runtime with no edits:
//  - engine.trace (TraceBus) events: run, agent, tool, remote_fetch, remote_call,
//    model_call, consent (note), agent_result (note);
//  - the consent hook in assistant-mount.js (the request text the card shows, the
//    visitor's decision) and the confirmation-dialog hook (asked, confirmed or not).
// "Crosses the gate" is the request text the consent card shows, which is what the runtime
// sends to the other site's agent. "Stays on this side" is worked out from the page's data.

/** The trace fields this file reads, by event kind. tests/relay.test.mjs pins them. */
export const RELAY_TRACE_FIELDS = Object.freeze({
  run: ["phase", "input", "status", "answerPreview", "durationMs", "error"],
  agent: ["phase", "origin", "agent", "isTopFrontMan"],
  tool: ["phase", "origin", "tool", "toolKind", "args", "status", "resultPreview"],
  remote_fetch: ["phase", "status", "peerOrigin", "fetchedUrls", "brand", "error"],
  remote_call: ["phase", "status", "peerOrigin", "brand", "responsePreview", "error"],
  model_call: ["phase", "status", "mock", "respModel", "model", "keySource"],
  consent: ["peerOrigin", "decision"],
  agent_result: ["origin", "agent", "text"],
});

/** A QR text in a request: long base64. */
const QR_RE = /[A-Za-z0-9+/]{40,}={0,2}/;
const CHECK_RE = /\bC(0[1-9]|1[0-2])\b/g;

function short(value, n = 90) {
  const s = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/** The demo script's closing note; the relay's SCRIPTED tag already says it. */
export function withoutDemoNote(text) {
  return String(text || "").replace(/\s*\(Demo: the wording is scripted[^)]*\)\s*$/, "").trim();
}

function verdictIn(preview) {
  return (/"verdict":"(\w+)"/.exec(String(preview || "")) || [])[1] || "";
}

/** Bytes of a string as UTF-8. */
export function utf8Bytes(text) {
  return new TextEncoder().encode(String(text || "")).length;
}

/**
 * Split the consent card's request text into what crosses: the QR text (if any) and the
 * question around it.
 *
 * :return: {qr, qrBytes, question, bytes}.
 */
export function splitRequest(requestText) {
  const text = String(requestText || "");
  const qr = QR_RE.exec(text)?.[0] || "";
  const question = qr ? text.replace(qr, "").replace(/[\s:]+$/, "").trim() : text.trim();
  return { qr, qrBytes: utf8Bytes(qr), question, bytes: utf8Bytes(text) };
}

export class RelayModel {
  /**
   * :param options: {ownHost: this page's host, peerName(host) -> label,
   *   standingGrant(host) -> true when the visitor chose "Always allow" for that host,
   *   gateContext() -> {stays, staysShort, receiptForQr}}.
   */
  constructor({ ownHost, peerName = (host) => host, standingGrant = () => false, gateContext = () => ({}) } = {}) {
    this.ownHost = ownHost;
    this.peerName = peerName;
    this.standingGrant = standingGrant;
    this.gateContext = gateContext;
    this.peerNotes = new Map();
    this.history = [];
    this.reset();
  }

  /** Start an empty relay (before the first question, or at a new turn). */
  reset() {
    this.steps = [];
    this.status = "idle";
    this.question = "";
    this.consent = null;
    this.pendingRemote = null;
    this.answer = "";
    this.receiptId = null;
    this.crossed = false;
    this.returned = false;
    this.models = 0;
    this.mock = false;
    this.respModel = "";
    this.durationMs = 0;
    this.waitMs = 0;
    this.agentSteps = new Map();
    this.seq = 0;
  }

  laneOf(host) {
    return !host || host === this.ownHost ? "desk" : "peer";
  }

  add(step) {
    const full = { id: ++this.seq, calls: [], ...step };
    this.steps.push(full);
    return full;
  }

  /** The numbers in the panel header. */
  meta() {
    return {
      steps: this.steps.length,
      consents: this.consent && this.consent.state !== "pending" ? 1 : 0,
      models: this.models,
      mock: this.mock,
      activeMs: Math.max(0, this.durationMs - this.waitMs),
      waitMs: this.waitMs,
    };
  }

  /**
   * One trace event. Returns true when the picture changed.
   */
  onEvent(ev) {
    if (!ev || typeof ev !== "object") return false;
    if (ev.kind === "run" && ev.phase === "start") {
      if (this.steps.length) this.history.unshift({ question: this.question, answer: this.answer, steps: this.steps.length });
      this.history = this.history.slice(0, 5);
      this.reset();
      this.status = "running";
      this.question = String(ev.input || "");
      const id = /receipt (\d+)/i.exec(this.question)?.[1];
      if (id) this.receiptId = Number(id);
      this.add({ lane: "desk", kind: "you", title: "You", text: `“${short(this.question, 160)}”` });
      return true;
    }
    if (this.status === "idle") return false;
    if (ev.kind === "run" && ev.phase === "end") {
      this.durationMs = Number(ev.durationMs) || 0;
      if (ev.status === "error") {
        this.status = "error";
        this.add({ lane: "desk", kind: "error", title: "The turn failed", text: short(ev.error || "", 200) });
      } else {
        this.status = "done";
        if (!this.answer) this.answer = withoutDemoNote(ev.answerPreview);
        this.add({ lane: "desk", kind: "answer", title: "Answer", text: this.answer, cites: this.cites(), back: this.returned });
      }
      return true;
    }
    if (ev.kind === "agent" && ev.phase === "start") {
      const lane = this.laneOf(ev.origin);
      const step = this.add({
        lane, kind: "agent", title: ev.agent, origin: ev.origin,
        text: lane === "peer"
          ? "Loaded by URL · runs in your tab on this page's model"
          : ev.isTopFrontMan ? "Runs in your tab." : "Runs in your tab (asked by the assistant).",
        cross: lane === "peer" && !this.crossed ? "out" : null,
      });
      if (lane === "peer") this.crossed = true;
      if (!this.agentSteps.has(ev.origin)) this.agentSteps.set(ev.origin, []);
      this.agentSteps.get(ev.origin).push(step);
      return true;
    }
    if (ev.kind === "agent" && ev.phase === "end") {
      this.agentSteps.get(ev.origin)?.pop();
      return false;
    }
    if (ev.kind === "tool" && ev.phase === "start" && ev.toolKind === "remote network") {
      // What the runtime will send to the other site's agent: the gate shows it (QA S-01).
      this.pendingRemote = { request: String(ev.args?.request ?? "") };
      return false;
    }
    if ((ev.kind === "remote_fetch" || ev.kind === "remote_call") && ev.phase === "start" && !this.consent && this.pendingRemote && this.standingGrant(ev.peerOrigin)) {
      // "Always allow" was chosen earlier: the runtime crosses without asking (Engine.requestConsent),
      // so no consent hook fires. Draw the crossing anyway, as a gate decided earlier.
      const ctx = this.gateContext() || {};
      this.consentAsked({ peerLabel: this.peerName(ev.peerOrigin), peerOrigin: ev.peerOrigin, requestText: this.pendingRemote.request },
        ctx.stays || [], ctx.receiptForQr || (() => null), ctx.staysShort || "");
      this.consent.state = "standing";
      this.consent.decidedAt = this.consent.askedAt;
      if (this.receiptId !== null) this.peerNotes.delete(this.receiptId);
      return true;
    }
    if (ev.kind === "tool" && ev.phase === "start") {
      if (ev.toolKind !== "website") return false; // agents and other sites are drawn as their own steps
      let step = this.currentAgent(ev.origin);
      if (!step) {
        step = this.add({ lane: this.laneOf(ev.origin), kind: "agent", title: ev.origin, text: "" });
        this.agentSteps.set(ev.origin, [step]);
      }
      const name = String(ev.tool || "").replace(/^website_/, "");
      const id = ev.args && Number.isInteger(ev.args.id) ? ev.args.id : null;
      if (id !== null && this.laneOf(ev.origin) === "desk") this.receiptId = id;
      step.calls.push({ name, args: ev.args || {}, receipt: id, result: "", status: "running" });
      return true;
    }
    if (ev.kind === "tool" && ev.phase === "end") {
      if (ev.toolKind !== "website") return false;
      const step = this.currentAgent(ev.origin);
      const name = String(ev.tool || "").replace(/^website_/, "");
      const call = step?.calls.findLast((c) => c.name === name && c.status === "running");
      if (!call) return false;
      call.status = ev.status === "ok" ? "ok" : "error";
      const preview = String(ev.resultPreview || "");
      const verdict = verdictIn(preview);
      if (/"status":"cancelled"/.test(preview)) call.result = "you said no";
      else if (/"ok":false/.test(preview)) call.result = "refused by the page";
      else call.result = verdict ? `verdict ${verdict}` : call.status === "ok" ? "done" : "failed";
      return true;
    }
    if (ev.kind === "consent" && ev.phase === "note" && ev.decision === "declined") {
      this.add({ lane: "peer", kind: "declined", title: "Not contacted", text: `${ev.peerOrigin} received nothing.` });
      if (this.receiptId !== null) this.peerNotes.set(this.receiptId, { state: "declined", text: "" });
      return true;
    }
    if (ev.kind === "remote_fetch" && ev.phase === "end") {
      if (ev.status === "ok") {
        this.fetched = Object.values(ev.fetchedUrls || {}).filter(Boolean).map((u) => { try { return new URL(u).pathname.split("/").pop(); } catch { return String(u); } });
        return false;
      }
      this.add({ lane: "peer", kind: "error", title: `Could not load ${this.peerName(ev.peerOrigin)}`, text: short(ev.error || "", 160) });
      if (this.receiptId !== null) this.peerNotes.set(this.receiptId, { state: "error", text: short(ev.error || "", 160) });
      return true;
    }
    if (ev.kind === "agent_result" && this.laneOf(ev.origin) === "peer") {
      this.peerAnswer = String(ev.text || "");
      return false;
    }
    if (ev.kind === "remote_call" && ev.phase === "end") {
      if (ev.status === "ok") {
        this.returned = true;
        const text = this.peerAnswer || String(ev.responsePreview || "");
        if (this.receiptId !== null) this.peerNotes.set(this.receiptId, { state: "answered", text, peer: ev.brand || this.peerName(ev.peerOrigin), grant: this.consent?.state || "" });
        return false;
      }
      const timedOut = /did not answer within|timed? ?out|abort/i.test(String(ev.error || ""));
      this.add({ lane: "peer", kind: "error", title: timedOut ? "Timed out: outcome unknown, not retried" : "The other site's agent failed", text: short(ev.error || "", 160) });
      if (this.receiptId !== null) this.peerNotes.set(this.receiptId, { state: "error", text: short(ev.error || "", 160) });
      return true;
    }
    if (ev.kind === "model_call" && ev.phase === "end") {
      this.models += 1;
      this.mock ||= ev.mock === true;
      if (ev.respModel) this.respModel = String(ev.respModel);
      return true;
    }
    return false;
  }

  currentAgent(origin) {
    return this.agentSteps.get(origin)?.at(-1) || null;
  }

  /** Check IDs the answer mentions (C01..C12). */
  cites() {
    return [...new Set(String(this.answer).match(CHECK_RE) || [])];
  }

  /** Use the chat's full answer instead of the trace's 300-character preview. */
  setAnswer(text) {
    this.answer = withoutDemoNote(text);
    const step = this.steps.findLast((s) => s.kind === "answer");
    if (step) {
      step.text = this.answer;
      step.cites = this.cites();
    }
  }

  /**
   * The consent hook fired: the runtime waits for the visitor.
   *
   * :param info: The runtime's consent info {peerLabel, peerOrigin, requestText}.
   * :param stays: Strings for "Stays on this side".
   * :param receiptForQr: (qr) -> receipt id or null.
   */
  consentAsked(info, stays = [], receiptForQr = () => null, staysShort = "") {
    const parts = splitRequest(info.requestText);
    const receipt = parts.qr ? receiptForQr(parts.qr) : null;
    if (receipt !== null && receipt !== undefined) this.receiptId = receipt;
    const crosses = [];
    if (parts.qr) crosses.push(`${receipt ? `Receipt ${receipt} QR text` : "A QR text"} (${parts.qrBytes} bytes)`);
    if (parts.question) crosses.push(parts.qr ? "The question" : `The question: “${short(parts.question, 80)}”`);
    this.consent = {
      peerLabel: info.peerLabel, peerOrigin: info.peerOrigin, requestText: String(info.requestText || ""),
      bytes: parts.bytes, crosses, stays, staysShort, state: "pending", askedAt: Date.now(), decidedAt: 0,
    };
    if (this.receiptId !== null) this.peerNotes.set(this.receiptId, { state: "pending", text: "" });
    this.add({ lane: "span", kind: "consent" });
  }

  /** The visitor clicked Allow, Always allow or Decline. */
  consentDecided(info, decision) {
    if (!this.consent) return;
    this.consent.state = decision === "decline" ? "declined" : decision === "always" ? "always" : "allowed";
    this.consent.decidedAt = Date.now();
    this.waitMs += this.consent.decidedAt - this.consent.askedAt;
  }

  /** The visitor revoked the standing "Always allow" for this gate's host. */
  revoked() {
    if (this.consent) this.consent.revoked = true;
  }

  /** The page's confirmation dialog opened for an agent's change. */
  reviewAsked(items) {
    const item = items?.[0];
    if (!item) return;
    const id = Number.isInteger(item.arguments?.id) ? item.arguments.id : null;
    if (id !== null) this.receiptId = id;
    this.review = this.add({ lane: "desk", kind: "review", title: "Waiting for you", text: `Confirm ${item.action.replace(/_/g, " ")}${id !== null ? ` (receipt ${id})` : ""} in the dialog.`, state: "pending", askedAt: Date.now() });
  }

  /** The visitor answered the dialog. */
  reviewDecided(confirmed) {
    const step = this.review;
    this.review = null;
    if (!step) return;
    step.state = confirmed ? "confirmed" : "kept";
    step.title = confirmed ? "You confirmed" : "You said no";
    step.text = step.text.replace(/^Confirm /, "").replace(/ in the dialog\.$/, confirmed ? "." : ": nothing changed.");
    this.waitMs += Date.now() - step.askedAt;
  }
}
