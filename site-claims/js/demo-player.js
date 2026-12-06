// "Play the 60-second demo": loads the sample claim and asks the scripted questions in the
// real chat, one at a time. It never answers for the visitor: the consent gate and every
// confirmation dialog wait for a real click (assistant-mount.js refuses scripted clicks).
// It refuses to run unless the runtime's consent card is in place and wrapped by this page
// (a bare Engine with no consent hook would allow every peer: SPIKE-DEMO-MODE risk 5), and
// it only ever sends the questions the script answers (risk 3).
import { DEMO_STEPS } from "./demo-model.js";

/** The chips' accessible name says what answers them (QA-REALMODEL D-5). */
export function chipsLabel(demo) {
  return demo ? "Scripted questions (demo, no AI)" : "Suggested questions for your model";
}

export const PLAY_REFUSED = "The demo cannot start: the assistant's consent card is not in place, so nothing was sent. Reload the page; everything else works without it.";

/**
 * Whether the player may drive the chat.
 *
 * :param mount: The AssistantMount.
 * :return: {ok: true} or {ok: false, reason}.
 */
export function canPlay(mount) {
  if (!mount?.consentHookInstalled?.()) return { ok: false, reason: PLAY_REFUSED };
  if (typeof document === "undefined" || !document.querySelector("#ns-input") || !document.querySelector("#ns-send")) {
    return { ok: false, reason: PLAY_REFUSED };
  }
  return { ok: true };
}

export class DemoPlayer {
  /**
   * :param options: {mount, loadSamples() -> Promise<bool>, say(text), select(id), busy() -> bool}.
   */
  constructor(options) {
    this.options = options;
    this.done = new Set();
    this.failed = new Set();
    this.pending = null;
  }

  /**
   * The next scripted step not yet answered. A step whose turn failed stays next, so the
   * tour does not move on past it (QA-REALMODEL D-4).
   */
  next() {
    return DEMO_STEPS.find((s) => !this.done.has(s.id)) || null;
  }

  /**
   * The turn of the last asked step ended. Only an answered turn moves the tour on.
   *
   * :param ok: True when the turn ended with an answer, false when it failed.
   */
  settle(ok) {
    const id = this.pending;
    if (!id) return;
    this.pending = null;
    if (ok) {
      this.done.add(id);
      this.failed.delete(id);
    } else {
      this.failed.add(id);
    }
  }

  /**
   * Ask one scripted question in the real chat. Refuses anything else.
   *
   * :param id: A DEMO_STEPS id.
   * :return: True when the question was sent.
   */
  ask(id) {
    const step = DEMO_STEPS.find((s) => s.id === id);
    if (!step) return false;
    const check = canPlay(this.options.mount);
    if (!check.ok) {
      this.options.say(check.reason);
      return false;
    }
    if (this.options.busy?.()) {
      this.options.say("The assistant is still working on the last question.");
      return false;
    }
    const input = document.querySelector("#ns-input");
    input.value = step.question;
    document.querySelector("#ns-send").click();
    this.pending = step.id;
    return true;
  }

  /** Load the sample claim, open receipt 3 and ask the first scripted question. */
  async play() {
    const check = canPlay(this.options.mount);
    if (!check.ok) {
      this.options.say(check.reason);
      return false;
    }
    const loaded = await this.options.loadSamples();
    if (!loaded) return false;
    this.options.select?.(3);
    this.done.clear();
    this.failed.clear();
    this.pending = null;
    await new Promise((resolve) => setTimeout(resolve, 500));
    return this.ask("c08");
  }
}
