// Test harness: Claim Desk (http://localhost:8081) calling QR Receipt Check
// (http://127.0.0.1:8080/qr-receipt-check/) in the real runtime copy, in Node. Files are
// served from disk by the spec repo's ExampleWeb stub fetch (which also fakes the bridge
// frame and runs our bridge-actions.js), and a scripted router answers model calls.
// Nothing leaves the process. The fake key is sk-test-not-a-real-key.
import { mkdtempSync, symlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { APP, SPEC_REPO, TARGETS } from "../../tools/paths.mjs";
export { APP };
export const VENDOR = SPEC_REPO;
const { ExampleWeb } = await import(path.join(VENDOR, "tests/linking/example_web.mjs"));
const { Engine } = await import(path.join(APP, "site-claims/runtime/engine.js"));
const { DeskPage, ClaimDesk } = await import(path.join(APP, "site-claims/js/desk-page.js"));
const siteActions = await import(path.join(APP, "site-claims/site-actions.js"));

export const KEY = "sk-test-not-a-real-key";
export const ROUTER = "http://127.0.0.1:8791/v1";
// The origins come from the committed configuration (local or production), so the same
// tests run before and after `configure --target production` (QA §4).
const deskNet = JSON.parse(readFileSync(path.join(APP, "site-claims/claim_desk.network.json"), "utf8"));
export const PEER_URL = deskNet.tools.find((t) => t.name === "claim_desk_assistant").tools.find((x) => /^https?:/.test(x));
export const CHECKER = new URL(PEER_URL).origin;
export const TARGET = Object.entries(TARGETS).find(([, t]) => t.checkerOrigin === CHECKER)?.[0];
if (!TARGET) throw new Error(`Unknown checker origin ${CHECKER}`);
export const CLAIMS = TARGETS[TARGET].claimsOrigin;
export const FRONT_MODEL = deskNet.tools.find((t) => t.name === "claim_desk_assistant").llm_config?.model_name || deskNet.llm_config.model_name;
export const PEER_TOOL = "qr_receipt_check_ksa_invoice_qr_check";
export { DeskPage, ClaimDesk };

/**
 * A scripted OpenAI-compatible router. decide(call) returns {tool, args} or {text}, where
 * call has role ("caller", "reviewer", "peer"), the tool names offered, the tool results
 * so far, the last user message and the system prompt.
 */
export class ScriptedRouter {
  constructor(decide) {
    this.decide = decide;
    this.records = [];
  }

  respond(method, urlPath, headers, body) {
    const rec = { method, path: urlPath, authorization: headers.authorization || null, body };
    this.records.push(rec);
    if (method === "GET" && urlPath.endsWith("/models")) {
      return { status: 200, type: "application/json", body: JSON.stringify({ object: "list", data: [{ id: "alibaba/qwen3.8-flash", object: "model" }] }) };
    }
    if (method !== "POST" || !urlPath.endsWith("/chat/completions")) return { status: 404, type: "text/plain", body: "Not found" };
    const parsed = JSON.parse(body);
    const messages = parsed.messages || [];
    const system = String(messages[0]?.content || "");
    const role = system.includes("on the QR Receipt Check website") ? "peer"
      : system.includes("You help the Claim Desk assistant apply") ? "reviewer"
        : system.includes("on the Claim Desk website") ? "caller" : "other";
    const call = {
      role,
      system,
      model: parsed.model,
      tools: (parsed.tools || []).map((t) => t.function.name),
      toolDescriptions: Object.fromEntries((parsed.tools || []).map((t) => [t.function.name, t.function.description])),
      results: messages.filter((m) => m.role === "tool").map((m) => String(m.content)),
      user: [...messages].reverse().find((m) => m.role === "user")?.content ?? "",
      messages,
    };
    rec.call = call;
    const reply = this.decide(call) || { text: "(no script)" };
    rec.reply = reply;
    const delta = reply.tool
      ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${this.records.length}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args ?? {}) } }] }
      : { role: "assistant", content: reply.text };
    const chunk = { id: "chatcmpl-test", object: "chat.completion.chunk", model: parsed.model, choices: [{ index: 0, delta, finish_reason: reply.tool ? "tool_calls" : "stop" }] };
    return { status: 200, type: "text/event-stream", body: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n` };
  }

  chats(role) {
    return this.records.filter((r) => r.call && (!role || r.call.role === role));
  }
}

/** A folder where /qr-receipt-check/ maps to site-checker, as on GitHub Pages. */
function checkerRoot() {
  const dir = mkdtempSync(path.join(tmpdir(), "qrc-root-"));
  symlinkSync(path.join(APP, "site-checker"), path.join(dir, "qr-receipt-check"));
  return dir;
}

/**
 * Set up both sites. The Claim Desk manifest is served without its action module (Node
 * cannot import it over the stub fetch); the test registers the same actions, from the
 * same file, on the engine instead.
 *
 * :param decide: The router script.
 * :param options: {serveChecker = true, replace: {url: json}, confirm: async (items) => bool,
 *   consent: "allow"|"decline", receipts: list for the page}.
 */
export async function setUp(decide, options = {}) {
  const router = new ScriptedRouter(decide);
  const web = new ExampleWeb(router, new URL(ROUTER).origin, KEY);
  web.serve(CLAIMS, path.join(APP, "site-claims"));
  if (options.serveChecker !== false) web.serve(CHECKER, checkerRoot());
  const manifest = JSON.parse(readFileSync(path.join(APP, "site-claims/agent-manifest.json"), "utf8"));
  const served = structuredClone(manifest);
  delete served.actions.module;
  delete served.actions.bridge;
  web.replace(`${CLAIMS}/agent-manifest.json`, served);
  for (const [url, value] of Object.entries(options.replace || {})) web.replace(url, value);
  web.setPage(CLAIMS);
  return { router, web, manifest, options };
}

/**
 * Run one visitor turn.
 *
 * :param options: {slyData, visitorModel, router: the router base URL (default ROUTER)}.
 * :return: {result, error, cards, trace, confirms, engine}.
 */
export async function runTurn(setup, message, { slyData, visitorModel = "", router = ROUTER } = {}) {
  const { web, options } = setup;
  const cards = [];
  const confirms = [];
  const savedLocation = globalThis.location;
  globalThis.location = new URL(`${CLAIMS}/`);
  web.install();
  let result = null;
  let error = null;
  let engine = null;
  try {
    engine = new Engine({ originUrl: CLAIMS, byokKey: KEY, routerOverride: router, modelOverride: visitorModel });
    engine.onConsent = async (info) => {
      cards.push({ ...info, requestsBefore: web.requests.length, checkerRequestsBefore: web.requestsTo(CHECKER, null).length });
      return options.consent || "allow";
    };
    engine.onActionConfirm = async (items) => {
      confirms.push(items);
      return options.confirm ? options.confirm(items) : false;
    };
    await engine.loadTop();
    const scope = { base: engine.top.base, network: engine.top.network.name };
    for (const def of siteActions.definitions()) engine.actions.register(scope, def);
    result = await engine.runTurn(message, { slyData });
  } catch (err) {
    error = err;
  } finally {
    web.restore();
    if (savedLocation === undefined) delete globalThis.location;
    else globalThis.location = savedLocation;
  }
  return { result, error, cards, confirms, trace: engine?.trace.events || [], engine };
}

/** Parse a website_* tool result receipt. */
export function receipt(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Load the six sample receipts into a fresh page object, as the page's button does. */
export async function loadSamplePage(clockMs) {
  const { SAMPLE_RECEIPTS, samplePayload } = await import(path.join(APP, "shared/fixtures.mjs"));
  const policy = JSON.parse(readFileSync(path.join(APP, "site-claims/expense-policy.json"), "utf8"));
  const page = DeskPage.page;
  page.policy = policy;
  page.clock = () => clockMs;
  page.reset({ discardFinal: true });
  page.faultForTests = null;
  page.addReceipts(SAMPLE_RECEIPTS.map((r, i) => ({
    file: r.file,
    payload: samplePayload(i),
    readError: samplePayload(i) ? null : "No QR code found in this image.",
    claimed: r.claimed,
    category: r.category,
  })));
  return page;
}
