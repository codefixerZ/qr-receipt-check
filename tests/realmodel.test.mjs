// QA-REALMODEL (2026-12-06): on the live site every request to google/gemma-4-31b-it:free
// came back HTTP 429 "temporarily rate-limited upstream". These tests cover the site-side
// answer: the free-model fallback around the pinned runtime's LlmClient (no runtime edit),
// readable provider errors (D-1), the advice by cause (D-2), the failed-turn status (D-3),
// the tour that does not move past a failed step (D-4) and the chips' name (D-5).
// No real provider is called: the router is the ExampleWeb stub or a fetch stub in Node.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setUp, runTurn, loadSamplePage, APP, CHECKER, CLAIMS, KEY } from "./helpers/two-sites.mjs";
import { NOW } from "../shared/fixtures.mjs";

const MF = await import(path.join(APP, "site-claims/js/model-fallback.js"));
const { installModelFallback, parseProviderError, errorKind, friendlyText, adviceText, modelPlan, FREE_MODEL_CHAIN, FALLBACK_NOTE, MAX_ATTEMPTS, BACKOFF_MS } = MF;
const { LlmClient } = await import(path.join(APP, "site-claims/runtime/llm.js"));
const { TraceBus } = await import(path.join(APP, "site-claims/runtime/trace.js"));
const { RelayModel, readableError } = await import(path.join(APP, "site-claims/js/relay-model.js"));
const { DemoPlayer, chipsLabel } = await import(path.join(APP, "site-claims/js/demo-player.js"));
const { AssistantMount, FAILED_STATUS_TEXT, PROVIDER_LIMIT_RE, TEMPLATE_STATUS } = await import(path.join(APP, "site-claims/js/assistant-mount.js"));
const { decide } = await import(path.join(APP, "shared/demo-model.js"));

const OR = "https://openrouter.ai/api/v1";
const [GEMMA, NEMOTRON, ERNIE] = FREE_MODEL_CHAIN;
const OWN = new URL(CLAIMS).host;
const PEER_HOST = new URL(CHECKER).host;
const SLY_FREE = { claimant_name: "Test Person", employee_id: "E-0001" };

// Provider bodies as OpenRouter sends them. BUSY is the one QA saw on the live site.
const BUSY = JSON.stringify({ error: { message: "Provider returned error", code: 429, metadata: { raw: `${GEMMA} is temporarily rate-limited upstream. Please retry shortly, or add your own key to accumulate your rate limits: https://openrouter.ai/settings/integrations`, provider_name: "Google AI Studio", is_byok: false } }, user_id: "user_test" });
const DAILY = JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day. Add 10 credits to unlock 1000 free model requests per day", code: 429, metadata: { headers: { "X-RateLimit-Limit": "50", "X-RateLimit-Remaining": "0", "X-RateLimit-Reset": "1765065600000" }, provider_name: null } }, user_id: "user_test" });
const MINUTE = JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-min. ", code: 429, metadata: { headers: { "X-RateLimit-Limit": "20", "X-RateLimit-Remaining": "0" }, provider_name: null } } });
const NO_AUTH = JSON.stringify({ error: { message: "No auth credentials found", code: 401 } });
const GROQ_TPM = JSON.stringify({ error: { message: "Rate limit reached for model `llama-x` in organization `org_x` service tier `on_demand` on tokens per minute (TPM): Limit 8000, Used 7000, Requested 3000.", type: "tokens", code: "rate_limit_exceeded" } });
/** The runtime's own error text: "LLM HTTP <status>: " + the body cut at 300 characters (runtime/llm.js). */
const runtimeText = (status, body) => `LLM HTTP ${status}: ${body.slice(0, 300)}`;

function sse(model, content) {
  const chunk = { id: "chatcmpl-test", object: "chat.completion.chunk", model, choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: "stop" }] };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

/** Replace fetch with a router stub; answer(model, body) -> {status, body}. */
function stubFetch(answer) {
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const body = JSON.parse(init.body || "{}");
    calls.push({ url: String(url), model: body.model, body, auth: !!init.headers?.Authorization });
    const a = answer(body.model, body);
    return new Response(a.body, { status: a.status, headers: { "Content-Type": a.status === 200 ? "text/event-stream" : "application/json" } });
  };
  return { calls, restore: () => { globalThis.fetch = saved; } };
}

function client(baseUrl = OR) {
  const trace = new TraceBus();
  return { trace, llm: new LlmClient({ baseUrl, apiKey: KEY, trace }) };
}

const noWait = (log) => async (ms, signal) => {
  log.push(ms);
  if (signal?.aborted) throw signal.reason;
};

// ---------------------------------------------------------------- error reading (D-1, D-2)

test("provider errors: busy upstream, daily, per-minute, auth and Groq TPM are told apart from the body", () => {
  const cases = [
    [runtimeText(429, BUSY), "busy"],
    [runtimeText(429, DAILY), "daily"],
    [runtimeText(429, MINUTE), "minute"],
    [runtimeText(401, NO_AUTH), "auth"],
    [runtimeText(429, GROQ_TPM), "minute"],
    [runtimeText(429, "Too Many Requests"), "rate"],
    [runtimeText(503, JSON.stringify({ error: { message: "Provider returned error", code: 503 } })), "busy"],
    [runtimeText(404, JSON.stringify({ error: { message: "No endpoints found for x/y:free.", code: 404 } })), "unavailable"],
    [runtimeText(400, JSON.stringify({ error: { message: "Provider returned error", code: 400, metadata: { raw: "tools are not supported" } } })), "other"],
  ];
  for (const [text, kind] of cases) {
    const info = parseProviderError(new Error(text));
    assert.equal(info?.kind, kind, text);
    const short = friendlyText(info);
    assert.ok(!/[{}"]/.test(short), `raw JSON in "${short}"`);
    assert.ok(short.length <= 200, short);
    assert.match(short, new RegExp(`HTTP ${info.status}`));
    // The chat's advice line reads the same sentence back to the same cause.
    assert.equal(errorKind(short), kind === "other" ? "other" : kind, short);
  }
  const busy = parseProviderError(runtimeText(429, BUSY));
  assert.equal(busy.provider, "Google AI Studio");
  assert.match(friendlyText(busy), /busy at its provider \(Google AI Studio\): HTTP 429, a limit shared by everyone, not your daily quota/);
  // Not a provider HTTP error: left alone.
  for (const text of ["An AI provider key is required for openrouter.ai.", "Couldn’t connect to the AI router at x", "The operation was aborted"]) {
    assert.equal(parseProviderError(new Error(text)), null, text);
  }
});

test("D-2: the advice names the real cause (busy for everyone ≠ your daily limit) and is picked up from the chat text", () => {
  assert.match(adviceText("busy"), /busy for everyone right now; your daily allowance is not used up\. Wait a minute/);
  assert.doesNotMatch(adviceText("busy"), /50 requests a day/);
  assert.match(adviceText("daily"), /about 50 requests a day .* resets at 00:00 UTC/);
  assert.match(adviceText("minute"), /Wait a minute/);
  for (const body of [BUSY, DAILY, MINUTE]) {
    const short = friendlyText(parseProviderError(runtimeText(429, body)));
    assert.match(short, PROVIDER_LIMIT_RE, short);
  }
  assert.match("⚠️ " + friendlyText(parseProviderError(runtimeText(503, JSON.stringify({ error: { message: "Provider returned error" } })))), PROVIDER_LIMIT_RE);
});

// ---------------------------------------------------------------- the model plan

test("model plan: only openrouter.ai with a :free model falls back, at most 3 models, gemma first", () => {
  assert.deepEqual(FREE_MODEL_CHAIN, ["google/gemma-4-31b-it:free", "nvidia/nemotron-3-ultra-550b-a55b:free", "baidu/ernie-5.5-flash-preview:free"]);
  assert.equal(MAX_ATTEMPTS, 3);
  assert.deepEqual(modelPlan(OR, GEMMA), [GEMMA, NEMOTRON, ERNIE]);
  assert.deepEqual(modelPlan(OR, "nvidia/nemotron-3.5-super-vl:free"), ["nvidia/nemotron-3.5-super-vl:free", GEMMA, NEMOTRON]);
  assert.deepEqual(modelPlan(OR, ERNIE), [ERNIE, GEMMA, NEMOTRON]);
  assert.deepEqual(modelPlan(OR, GEMMA, { preferred: NEMOTRON }), [NEMOTRON, GEMMA, ERNIE]);
  // A paid model, another provider, or the scripted demo: no swap.
  assert.deepEqual(modelPlan(OR, "anthropic/claude-x"), ["anthropic/claude-x"]);
  assert.deepEqual(modelPlan("https://api.groq.com/openai/v1", "llama:free"), ["llama:free"]);
  assert.deepEqual(modelPlan(`${CLAIMS}/demo-model/v1`, GEMMA, { mock: true }), [GEMMA]);
  assert.deepEqual(modelPlan(OR, GEMMA, { mock: true }), [GEMMA]);
});

// ---------------------------------------------------------------- the wrapper on the real LlmClient

test("fallback: gemma busy → waits, asks nemotron, which answers; the trace shows both calls and the switch", async () => {
  const waits = [];
  let now = 1_000;
  const handle = installModelFallback(LlmClient, { sleep: noWait(waits), now: () => now });
  const net = stubFetch((model) => (model === GEMMA ? { status: 429, body: BUSY } : { status: 200, body: sse(model, `hello from ${model}`) }));
  try {
    const { llm, trace } = client();
    const out = await llm.chat({ model: GEMMA, messages: [{ role: "user", content: "hi" }], origin: OWN });
    assert.equal(out.content, `hello from ${NEMOTRON}`);
    assert.deepEqual(net.calls.map((c) => c.model), [GEMMA, NEMOTRON]);
    assert.deepEqual(waits, [BACKOFF_MS[0]]);
    // The runtime's own body: no `models` field was smuggled in; the key went only to the router.
    for (const c of net.calls) {
      assert.equal(new URL(c.url).host, "openrouter.ai");
      assert.equal(Object.hasOwn(c.body, "models"), false);
      assert.equal(c.auth, true);
    }
    const ends = trace.events.filter((e) => e.kind === "model_call" && e.phase === "end");
    assert.equal(ends.length, 2);
    assert.equal(ends[0].status, "error");
    assert.equal(ends[0].model, GEMMA);
    assert.match(ends[0].error, /^LLM HTTP 429: .*rate-limited upstream/, "the raw provider answer stays in the trace");
    assert.equal(ends[1].status, "ok");
    assert.equal(ends[1].respModel, NEMOTRON);
    const note = trace.events.find((e) => e.kind === FALLBACK_NOTE);
    assert.deepEqual([note.from, note.to, note.httpStatus, note.reason, note.provider], [GEMMA, NEMOTRON, 429, "busy", "Google AI Studio"]);
    assert.deepEqual(handle.state.lastAnswer, { asked: GEMMA, answered: NEMOTRON, requested: NEMOTRON, fellBack: true, attempts: [{ model: GEMMA, status: 429, kind: "busy" }, { model: NEMOTRON, status: 200, kind: "ok" }] });

    // The next step within 5 minutes starts with the model that answered (no wasted 429).
    net.calls.length = 0;
    await llm.chat({ model: GEMMA, messages: [{ role: "user", content: "again" }] });
    assert.deepEqual(net.calls.map((c) => c.model), [NEMOTRON]);
    // After that, gemma is asked first again.
    now += 6 * 60 * 1000;
    net.calls.length = 0;
    await llm.chat({ model: GEMMA, messages: [{ role: "user", content: "later" }] });
    assert.deepEqual(net.calls.map((c) => c.model), [GEMMA, NEMOTRON]);
  } finally {
    net.restore();
    handle.uninstall();
  }
  assert.equal(LlmClient.prototype.chat.__modelFallback, undefined, "uninstall puts the runtime's own chat back");
});

test("fallback: all three busy → exactly 3 requests, then one short sentence; raw JSON only on error.raw and in the trace", async () => {
  const waits = [];
  const handle = installModelFallback(LlmClient, { sleep: noWait(waits) });
  const net = stubFetch(() => ({ status: 429, body: BUSY }));
  try {
    const { llm, trace } = client();
    const error = await llm.chat({ model: GEMMA, messages: [] }).then(() => null, (e) => e);
    assert.ok(error);
    assert.deepEqual(net.calls.map((c) => c.model), [GEMMA, NEMOTRON, ERNIE]);
    assert.deepEqual(waits, [...BACKOFF_MS]);
    assert.equal(error.kind, "busy");
    assert.equal(error.message, "The free model is busy at its provider (Google AI Studio): HTTP 429, a limit shared by everyone, not your daily quota. Tried 3 free models (gemma-4-31b-it:free, nemotron-3-ultra-550b-a55b:free, ernie-5.5-flash-preview:free); none could answer.");
    assert.match(error.raw, /^LLM HTTP 429: \{"error"/);
    assert.equal(trace.events.filter((e) => e.kind === "model_call" && e.phase === "end" && e.status === "error").length, 3);
    assert.equal(trace.events.filter((e) => e.kind === FALLBACK_NOTE).length, 2);
  } finally {
    net.restore();
    handle.uninstall();
  }
});

test("no fallback on the visitor's own limits, a refused key, a paid model or another provider (1 request each)", async () => {
  const handle = installModelFallback(LlmClient, { sleep: noWait([]) });
  try {
    const cases = [
      [OR, GEMMA, 429, DAILY, "daily"],
      [OR, GEMMA, 429, MINUTE, "minute"],
      [OR, GEMMA, 401, NO_AUTH, "auth"],
      [OR, "anthropic/claude-x", 429, BUSY, "busy"],
      ["https://api.groq.com/openai/v1", "llama-x:free", 429, GROQ_TPM, "minute"],
    ];
    for (const [base, model, status, body, kind] of cases) {
      const net = stubFetch(() => ({ status, body }));
      try {
        const error = await client(base).llm.chat({ model, messages: [] }).then(() => null, (e) => e);
        assert.equal(net.calls.length, 1, `${model} ${kind}`);
        assert.equal(error.kind, kind);
        assert.ok(!error.message.includes("{"), error.message);
      } finally {
        net.restore();
      }
    }
  } finally {
    handle.uninstall();
  }
});

test("fallback: a steer/stop during the wait aborts; nothing more is sent", async () => {
  const handle = installModelFallback(LlmClient, { backoffMs: [50, 50] });
  const net = stubFetch(() => ({ status: 429, body: BUSY }));
  try {
    const stop = new AbortController();
    const pending = client().llm.chat({ model: GEMMA, messages: [], signal: stop.signal });
    setTimeout(() => stop.abort(Object.assign(new Error("steered"), { name: "AbortError" })), 10);
    const error = await pending.then(() => null, (e) => e);
    assert.equal(error?.name, "AbortError");
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(net.calls.length, 1);
  } finally {
    net.restore();
    handle.uninstall();
  }
});

// ---------------------------------------------------------------- a whole turn on the real runtime

/** A router at openrouter.ai: the demo script answers, but `busy` models get the upstream 429. */
function openRouterSetup(busy) {
  return setUp(decide, {}).then((setup) => {
    setup.web.routerOrigin = "https://openrouter.ai";
    const respond = setup.router.respond.bind(setup.router);
    setup.models = [];
    setup.router.respond = (method, urlPath, headers, body) => {
      if (method === "POST" && urlPath.endsWith("/chat/completions")) {
        const model = JSON.parse(body).model;
        setup.models.push(model);
        if (busy.includes(model)) return { status: 429, type: "application/json", body: BUSY };
      }
      return respond(method, urlPath, headers, body);
    };
    return setup;
  });
}

function relayFor(run) {
  const model = new RelayModel({ ownHost: OWN, peerName: (h) => (h === PEER_HOST ? "QR Receipt Check" : h), peerLabel: "QR Receipt Check" });
  for (const ev of run.trace) model.onEvent(ev);
  return model;
}

test("C08 turn with gemma busy: the turn answers on nemotron (caller and checker agent), consent first, the relay names the model", async () => {
  await loadSamplePage(NOW);
  const handle = installModelFallback(LlmClient, { sleep: noWait([]) });
  try {
    const setup = await openRouterSetup([GEMMA]);
    const run = await runTurn(setup, "Ask the QR checker what warning C08 on receipt 3 means.", { slyData: SLY_FREE, visitorModel: GEMMA, router: OR });
    assert.equal(run.error, null, run.error?.stack);
    assert.match(run.result.text, /C08 warning: VAT 8\.00 is not 15\/115/);
    assert.equal(run.cards.length, 1, "the consent card still decides the hand-off");
    assert.equal(run.cards[0].checkerRequestsBefore, 0);
    // One 429 on gemma, then nemotron for the rest of the turn (sticky), peer included.
    assert.equal(setup.models[0], GEMMA);
    assert.ok(setup.models.slice(1).every((m) => m === NEMOTRON), setup.models.join(","));
    assert.ok(setup.router.chats("peer").length >= 1, "the checker's agent ran on the fallback too");
    const relay = relayFor(run);
    assert.equal(relay.status, "done");
    assert.equal(relay.answeredLine(), `Answered by ${NEMOTRON} (fallback: gemma-4-31b-it:free busy)`);
    assert.ok(!relay.steps.some((s) => s.kind === "error"));
  } finally {
    handle.uninstall();
  }
});

test("D-1: all free models busy → the turn fails safely with one readable line; nothing crossed; raw stays in the trace", async () => {
  await loadSamplePage(NOW);
  const handle = installModelFallback(LlmClient, { sleep: noWait([]) });
  try {
    const setup = await openRouterSetup(FREE_MODEL_CHAIN);
    const run = await runTurn(setup, "Ask the QR checker what warning C08 on receipt 3 means.", { slyData: SLY_FREE, visitorModel: GEMMA, router: OR });
    assert.ok(run.error);
    assert.equal(setup.models.length, 3);
    assert.doesNotMatch(run.error.message, /[{}]/, "the chat bubble gets the short sentence");
    assert.equal(run.cards.length, 0);
    assert.equal(setup.web.requestsTo(CHECKER, null).length, 0);
    const relay = relayFor(run);
    assert.equal(relay.status, "error");
    const step = relay.steps.find((s) => s.kind === "error");
    assert.equal(step.text, `${run.error.message} Nothing was sent to QR Receipt Check.`);
    assert.equal(step.rawTrace, true);
    assert.equal(relay.answeredLine(), "Last turn failed: the reason is in the relay and the chat");
    const raw = run.trace.filter((e) => e.kind === "model_call" && e.status === "error").map((e) => e.error);
    assert.equal(raw.length, 3);
    for (const r of raw) assert.match(r, /^LLM HTTP 429: \{"error"/);
  } finally {
    handle.uninstall();
  }
});

test("D-1: a raw provider error in a run event (no wrapper) is still shown as words in the relay", () => {
  const model = new RelayModel({ ownHost: OWN, peerLabel: "QR Receipt Check" });
  model.onEvent({ kind: "run", phase: "start", input: "x" });
  model.onEvent({ kind: "run", phase: "end", status: "error", error: runtimeText(429, BUSY) });
  const step = model.steps.find((s) => s.kind === "error");
  assert.equal(step.text, "The free model is busy at its provider (Google AI Studio): HTTP 429, a limit shared by everyone, not your daily quota. Nothing was sent to QR Receipt Check.");
  assert.equal(readableError("plain words stay"), "plain words stay");
  // After a crossing, the relay does not claim nothing was sent.
  const crossed = new RelayModel({ ownHost: OWN, peerLabel: "QR Receipt Check" });
  crossed.onEvent({ kind: "run", phase: "start", input: "x" });
  crossed.consentAsked({ peerLabel: "QR Receipt Check", peerOrigin: PEER_HOST, requestText: "q" });
  crossed.consentDecided({}, "allow");
  crossed.onEvent({ kind: "run", phase: "end", status: "error", error: runtimeText(429, BUSY) });
  assert.doesNotMatch(crossed.steps.at(-1).text, /Nothing was sent/);
});

// ---------------------------------------------------------------- D-3, D-4, D-5

class FakeNode {
  constructor(classes = [], text = "") {
    this.cls = new Set(classes);
    this.textContent = text;
    this.attrs = {};
    this.children = {};
    this.classList = { contains: (c) => this.cls.has(c), add: (c) => this.cls.add(c), remove: (c) => this.cls.delete(c) };
  }

  querySelector(sel) { return this.children[sel] || null; }

  setAttribute(k, v) { this.attrs[k] = v; }
}

test("D-3: after a failed turn the agents box says it stopped, and this site's agent is not 'done'", () => {
  assert.equal(AssistantMount.statusFor("Done — see your answer on the left.", false), TEMPLATE_STATUS["Done — see your answer on the left."]);
  assert.equal(AssistantMount.statusFor("Done — see your answer on the left.", true), FAILED_STATUS_TEXT);
  assert.equal(AssistantMount.statusFor("Planning your trip…", true), "Working on your question…");
  const status = new FakeNode([], "Done: the answer is in the chat.");
  const dot = new FakeNode();
  const node = new FakeNode(["ns-anode", "done"]);
  node.children[".ns-adot"] = dot;
  const root = new FakeNode();
  root.children["#ns-status-text"] = status;
  root.children["#ns-anodes .ns-anode"] = node;
  const savedDoc = globalThis.document;
  globalThis.document = { querySelector: (s) => (s === "#agent-app" ? root : null) };
  try {
    const trace = new TraceBus();
    AssistantMount.watchTurnOutcome({ trace });
    const run = trace.start("run", { input: "x" });
    assert.equal(AssistantMount.lastTurnFailed, false);
    trace.fail(run, new Error("The free model is busy at its provider: HTTP 429"));
    assert.equal(AssistantMount.lastTurnFailed, true);
    assert.equal(status.textContent, FAILED_STATUS_TEXT);
    assert.equal(node.cls.has("done"), false);
    assert.equal(node.cls.has("failed"), true);
    assert.equal(dot.attrs.title, "failed");
    // A turn that answers leaves "Done" alone.
    const ok = trace.start("run", { input: "y" });
    trace.end(ok, {});
    assert.equal(AssistantMount.lastTurnFailed, false);
  } finally {
    if (savedDoc === undefined) delete globalThis.document;
    else globalThis.document = savedDoc;
  }
});

test("D-3 pins: the runtime still says 'Done' on every run end, draws #ns-anodes nodes with a status class, and fails the run span", () => {
  const ui = readFileSync(path.join(APP, "site-claims/runtime/ui.js"), "utf8");
  const engine = readFileSync(path.join(APP, "site-claims/runtime/engine.js"), "utf8");
  assert.match(ui, /ev\.phase === "end" && ev\.kind === "run"\) \{[\s\S]{0,200}statusText\.textContent = "Done — see your answer on the left\.";/);
  assert.ok(ui.includes('el.className = "ns-anode " + st;'));
  assert.ok(ui.includes('<span class="ns-adot"'));
  assert.ok(ui.includes('id="ns-anodes"') && ui.includes('id="ns-status-text"'));
  assert.ok(engine.includes("this.trace.fail(runSpan, err);"));
  assert.ok(ui.includes('addBubble(msgs, "bot", "⚠️ " + err.message);'), "the chat shows the thrown error's message (our short sentence)");
  // The runtime's LlmClient is what the wrapper patches; its error text is what parseProviderError reads.
  const llm = readFileSync(path.join(APP, "site-claims/runtime/llm.js"), "utf8");
  assert.ok(llm.includes("throw new Error(`LLM HTTP ${resp.status}: ${txt.slice(0, 300)}`);"));
  assert.ok(llm.includes("async chat({ model, messages, tools, origin, parentSpan, onContentDelta, signal })"));
});

test("D-4: a failed step stays the tour's next step; only an answered turn moves it on", () => {
  const savedDoc = globalThis.document;
  const sent = [];
  const input = { value: "" };
  globalThis.document = { querySelector: (s) => (s === "#ns-input" ? input : s === "#ns-send" ? { click: () => sent.push(input.value) } : null) };
  try {
    const player = new DemoPlayer({ mount: { consentHookInstalled: () => true }, say: () => {}, busy: () => false });
    assert.equal(player.ask("c08"), true);
    assert.equal(sent.length, 1);
    assert.equal(player.next().id, "c08", "not marked done when it is only sent");
    player.settle(false);
    assert.equal(player.next().id, "c08", "after a failure the highlight stays on the failed step");
    assert.ok(player.failed.has("c08"));
    player.settle(true); // no pending step: nothing changes
    assert.equal(player.next().id, "c08");
    player.ask("c08");
    player.settle(true);
    assert.equal(player.next().id, "policy");
    assert.equal(player.failed.has("c08"), false);
  } finally {
    if (savedDoc === undefined) delete globalThis.document;
    else globalThis.document = savedDoc;
  }
  const site = readFileSync(path.join(APP, "site-claims/site.js"), "utf8");
  assert.ok(site.includes('player.settle(model.status === "done")'), "site.js settles the step when the relay's turn ends");
  assert.ok(site.includes('" failed"'), "a failed step's chip is marked");
});

test("D-5: the chips' accessible name follows the mode", () => {
  assert.equal(chipsLabel(true), "Scripted questions (demo, no AI)");
  assert.equal(chipsLabel(false), "Suggested questions for your model");
  const site = readFileSync(path.join(APP, "site-claims/site.js"), "utf8");
  assert.ok(site.includes('box.setAttribute("aria-label", chipsLabel(demo));'));
  assert.ok(site.includes("setUpChips(player, engine, mode.demo)"));
  const html = readFileSync(path.join(APP, "site-claims/index.html"), "utf8");
  assert.match(html, /id="demo-chips" role="group" aria-label="Suggested questions"/);
});

test("the mount installs the fallback from site code only, on the runtime's own llm.js module", () => {
  const mount = readFileSync(path.join(APP, "shared/assistant-mount.js"), "utf8");
  assert.ok(mount.includes('await import(new URL("runtime/llm.js", siteBase).href)'));
  assert.ok(mount.includes("installModelFallback(LlmClient"));
  assert.ok(mount.includes("AssistantMount.watchTurnOutcome(engine);"));
  // The connected setup's model (runtime/openrouter-connect.js) is the chain's first model.
  const connect = readFileSync(path.join(APP, "site-claims/runtime/openrouter-connect.js"), "utf8");
  assert.ok(connect.includes(`static MODEL = "${GEMMA}";`));
  const net = JSON.parse(readFileSync(path.join(APP, "site-claims/claim_desk.network.json"), "utf8"));
  assert.equal(net.llm_config.model_name, GEMMA);
});

test("R-1: a 401/402/403 is never 'busy', even when its text says overloaded or rate-limited upstream", () => {
  assert.equal(errorKind('LLM HTTP 401: {"error":{"message":"Provider overloaded"}}'), "auth");
  assert.equal(errorKind('LLM HTTP 403: temporarily rate-limited upstream'), "auth");
  assert.equal(errorKind('LLM HTTP 402: overloaded'), "credits");
  assert.equal(errorKind("overloaded", 401), "auth");
  assert.equal(errorKind('LLM HTTP 429: temporarily rate-limited upstream'), "busy");
});
