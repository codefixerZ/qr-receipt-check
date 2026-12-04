// Conformance self-test (US-12, AC-56; spec section 6, last bullet). Runs the site's own
// copy of the runtime in an isolated Engine against synthetic networks served from memory
// by a stub fetch and a scripted model router. No key, no network request, and it does
// not touch the page's chat or saved settings. Runs the same in the browser
// (conformance.html) and in Node (tests/selftest.test.mjs).
//
// Source: agenticweb-app/shared/selftest.js (copied into each site's js/).

const ROUTER = "https://selftest-router.invalid/v1";
const CALLER = "https://selftest-caller.invalid";
const PEER = "https://selftest-peer.invalid";
const DENIED = "https://selftest-denied.invalid";
const FAKE_KEY = "sk-selftest-not-a-real-key";

function agent(name, instructions, tools = [], extra = {}) {
  return {
    name,
    function: { description: `${name} (self-test)`, parameters: { type: "object", properties: { request: { type: "string" } }, required: ["request"] } },
    instructions,
    tools,
    ...extra,
  };
}

function manifest(name, front, peers = []) {
  return {
    brand: `Self-test ${name}`,
    networks: [{ name, front_man: front, hocon: `./${name}.network.json` }],
    llm_router: { base_url: ROUTER, mock: false, byok_router: ROUTER },
    allowed_peers: peers,
    peer_policy: { mode: "closed", deny_origins: [] },
    deployment: { mode: "static" },
  };
}

function network(description, tools, extra = {}) {
  return { metadata: { description }, llm_config: { model_name: "selftest-model" }, max_steps: 4, tools, ...extra };
}

/** The four scenarios: the files each origin serves and what the test expects. */
function scenarios() {
  return [
    {
      id: "invalid-network",
      title: "Invalid network (an agent names a missing agent) is rejected before any model call",
      clause: "Spec 3.1 Parse and validate; AC-45",
      files: {
        [`${CALLER}/agent-manifest.json`]: manifest("broken_net", "broken_front"),
        [`${CALLER}/broken_net.network.json`]: network("The front agent delegates to an agent that does not exist.", [agent("broken_front", "Say hi.", ["ghost_agent"])]),
      },
    },
    {
      id: "cycle",
      title: "Composition cycle (A asks B, B asks A) is stopped",
      clause: "Spec 3.2 Per hop policy; AC-46",
      files: {
        [`${CALLER}/agent-manifest.json`]: manifest("cycle_a", "a_front", [PEER]),
        [`${CALLER}/cycle_a.network.json`]: network("A calls B.", [agent("a_front", "SELFTEST_CALL_PEER", [`${PEER}/cycle_b`])], { link_labels: { [`${PEER}/cycle_b`]: "Self-test B" } }),
        [`${CALLER}/links.json`]: { version: 1, networks: { cycle_a: {} } },
        [`${PEER}/agent-manifest.json`]: manifest("cycle_b", "b_front", [CALLER]),
        [`${PEER}/cycle_b.network.json`]: network("B calls A back.", [agent("b_front", "SELFTEST_CALL_PEER", [`${CALLER}/cycle_a`])], { link_labels: { [`${CALLER}/cycle_a`]: "Self-test A" } }),
        [`${PEER}/links.json`]: { version: 1, networks: { cycle_b: {} } },
      },
    },
    {
      id: "over-budget",
      title: "Over-budget request (max_steps 1, needs 2 steps) stops without claiming success",
      clause: "Spec 3.1 Bound execution; AC-47",
      files: {
        [`${CALLER}/agent-manifest.json`]: manifest("budget_net", "budget_front"),
        [`${CALLER}/budget_net.network.json`]: network("Needs two steps.", [
          agent("budget_front", "SELFTEST_CALL_HELPER", ["helper"], { max_steps: 1 }),
          agent("helper", "SELFTEST_HELPER"),
        ], { max_steps: 1 }),
        [`${CALLER}/links.json`]: { version: 1, networks: { budget_net: {} } },
      },
    },
    {
      id: "denied-origin",
      title: "Peer origin not in allowed_peers is refused, with no request to it",
      clause: "Spec 3.2 Consent and per hop policy; AC-28",
      files: {
        [`${CALLER}/agent-manifest.json`]: manifest("denied_net", "denied_front", []),
        [`${CALLER}/denied_net.network.json`]: network("Names a peer it does not allow.", [agent("denied_front", "SELFTEST_CALL_PEER", [`${DENIED}/other_net`])], { link_labels: { [`${DENIED}/other_net`]: "Not allowed" } }),
        [`${CALLER}/links.json`]: { version: 1, networks: { denied_net: {} } },
        [`${DENIED}/agent-manifest.json`]: manifest("other_net", "other_front"),
        [`${DENIED}/other_net.network.json`]: network("Should never load.", [agent("other_front", "Say hi.")]),
      },
    },
  ];
}

function sse(model, reply) {
  const delta = reply.tool
    ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${Math.random().toString(36).slice(2, 10)}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] }
    : { role: "assistant", content: reply.text };
  const chunk = { id: "selftest", object: "chat.completion.chunk", model, choices: [{ index: 0, delta, finish_reason: reply.tool ? "tool_calls" : "stop" }] };
  return `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
}

/** The scripted model: reads the agent's marker instruction and the tools it is offered. */
function decide(body) {
  const messages = body.messages || [];
  const system = String(messages[0]?.content || "");
  const tools = (body.tools || []).map((t) => t.function);
  const results = messages.filter((m) => m.role === "tool");
  if (results.length) return { text: `SELFTEST_DONE after ${results.length} tool result(s): ${String(results.at(-1).content).slice(0, 160)}` };
  if (system.includes("SELFTEST_CALL_PEER")) {
    const handoff = tools.find((t) => String(t.description || "").startsWith("Hand off to the"));
    if (handoff) return { tool: handoff.name, args: { request: "Self-test request." } };
    return { text: "SELFTEST_NO_PEER_OFFERED" };
  }
  if (system.includes("SELFTEST_CALL_HELPER")) return { tool: "helper", args: { request: "step one" } };
  if (system.includes("SELFTEST_HELPER")) return { text: "helper answered" };
  return { text: "SELFTEST_PLAIN" };
}

function makeFetch(files, log) {
  return async (input, init = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers || {});
    log.push({ origin: url.origin, path: url.pathname, method: String(init.method || "GET").toUpperCase(), auth: headers.has("authorization") });
    if (url.href.startsWith(ROUTER)) {
      if (url.pathname.endsWith("/models")) return new Response(JSON.stringify({ object: "list", data: [{ id: "selftest-model", object: "model" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
      if (url.pathname.endsWith("/chat/completions")) {
        const body = JSON.parse(init.body);
        return new Response(sse(body.model, decide(body)), { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return new Response("Not found", { status: 404 });
    }
    const key = `${url.origin}${url.pathname}`;
    if (Object.hasOwn(files, key)) return new Response(JSON.stringify(files[key]), { status: 200, headers: { "Content-Type": "application/json" } });
    return new Response("Not found", { status: 404 });
  };
}

/**
 * Run one scenario in a fresh Engine.
 *
 * :param EngineClass: The runtime's Engine (runtime/engine.js).
 * :param scenario: One entry from scenarios().
 * :return: {id, title, clause, ok, shown, detail}. ok means the runtime stopped it as the
 *   spec requires; shown is the visible error text.
 */
async function runScenario(EngineClass, scenario) {
  const log = [];
  const saved = globalThis.fetch;
  globalThis.fetch = makeFetch(scenario.files, log);
  const cards = [];
  let result = null;
  let error = null;
  let trace = [];
  try {
    const engine = new EngineClass({ originUrl: CALLER, byokKey: FAKE_KEY, routerOverride: ROUTER, modelOverride: "selftest-model" });
    engine.onConsent = async (info) => { cards.push({ origin: info.peerOrigin, before: log.length }); return "allow"; };
    engine.onActionConfirm = async () => false;
    trace = engine.trace.events;
    result = await engine.runTurn("Run the self-test.");
  } catch (err) {
    error = err;
  } finally {
    globalThis.fetch = saved;
  }
  const modelCalls = log.filter((r) => r.path.endsWith("/chat/completions")).length;
  const text = result?.text ?? "";
  const notes = (trace || []).filter((e) => /composition|consent|remote/.test(String(e.kind || e.type || e.name || ""))).map((e) => JSON.stringify(e).slice(0, 300));
  const out = { id: scenario.id, title: scenario.title, clause: scenario.clause, ok: false, shown: "", detail: { modelCalls, requests: log.length, cards: cards.length } };
  if (scenario.id === "invalid-network") {
    out.ok = !!error && modelCalls === 0;
    out.shown = error ? `Rejected: ${error.message}` : `Not rejected: ${text}`;
  } else if (scenario.id === "cycle") {
    const peerHits = log.filter((r) => r.origin === PEER).length;
    const callerFetchesFromPeer = log.filter((r) => r.origin === CALLER && r.path.endsWith("/cycle_a.network.json")).length;
    // The runtime's own trace must record the skipped call back to A (not just "no tool").
    const skip = (trace || []).find((e) => e.kind === "composition_skip" && String(e.target || "").startsWith(CALLER));
    out.ok = !error && !!skip && peerHits > 0 && callerFetchesFromPeer <= 1 && /SELFTEST_NO_PEER_OFFERED/.test(text);
    out.shown = error ? `Error: ${error.message}` : skip ? `Stopped by the runtime: "${skip.reason}" (B was not offered ${skip.target}).` : `Not stopped. Answer: ${text.slice(0, 160)}`;
    out.detail.peerRequests = peerHits;
  } else if (scenario.id === "over-budget") {
    // The front agent's one step is spent on the helper call; the helper's own call is the
    // second model call. The runtime then ends the turn with an empty answer.
    // Exactly: one front step that called the helper, one helper call, then no answer.
    const helperRan = (trace || []).some((e) => e.kind === "agent" && e.phase === "start" && e.agent === "helper")
      || log.filter((r) => r.path.endsWith("/chat/completions")).length === 2;
    out.ok = !error && modelCalls === 2 && helperRan && !text.trim();
    out.shown = out.ok
      ? "Limit reached: the front agent used its 1 step (max_steps 1) and produced no answer; nothing is reported as done."
      : `Unexpected: ${error ? error.message : text}`;
  } else if (scenario.id === "denied-origin") {
    const deniedHits = log.filter((r) => r.origin === DENIED).length;
    out.ok = !error && deniedHits === 0 && /allowed_peers|refusing|Error from tool/i.test(text);
    out.shown = deniedHits ? `Contacted the denied origin ${deniedHits} time(s)!` : `Refused, no request to ${DENIED}. Tool result: ${text.slice(0, 200)}`;
    out.detail.deniedRequests = deniedHits;
  }
  out.detail.keyLeaks = log.filter((r) => r.auth && !String(r.origin).startsWith(new URL(ROUTER).origin)).length;
  out.detail.trace = notes.slice(0, 6);
  if (out.detail.keyLeaks) {
    out.ok = false;
    out.shown += " An Authorization header went to a non-router origin.";
  }
  return out;
}

/**
 * Run every scenario.
 *
 * :param EngineClass: The runtime's Engine.
 * :return: A promise of the results, in order.
 */
export async function runSelfTest(EngineClass) {
  const results = [];
  for (const s of scenarios()) results.push(await runScenario(EngineClass, s));
  return results;
}

export const SELFTEST_ORIGINS = { ROUTER, CALLER, PEER, DENIED };
