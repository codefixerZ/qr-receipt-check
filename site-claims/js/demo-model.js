// "Demo · no key": a scripted stand-in for the AI model, answering in this tab.
//
// Claim Desk's manifest publishes it as its default router, marked `llm_router.mock: true`
// (spec §4 "Default inference": a default router that works without a visitor key). The
// runtime then runs the real network with no key: the real consent card, the real fetch of
// QR Receipt Check's manifest and network from its own origin, and its real
// check_invoice_qr in the hidden bridge frame. Only the model's words come from this
// script, and the runtime labels every call as mock. With a visitor key the runtime
// switches to `byok_router` (OpenRouter) and never calls this.
//
// Nothing here approves anything: a consent card or a confirmation dialog still waits
// for the visitor's click. Source: agenticweb-app/shared/demo-model.js.

/** Folder under the site base where the scripted router answers. */
export const DEMO_MODEL_PATH = "demo-model/v1";
/** The model name the scripted router reports. */
export const DEMO_MODEL_NAME = "scripted-demo (no AI)";
const PEER_TOOL = "qr_receipt_check_ksa_invoice_qr_check";
/**
 * The scripted tour, in judge-path order. The page's "Play" driver and its chips only ever
 * send these questions (the script has real, tool-backed answers for them and nothing else).
 */
export const DEMO_STEPS = Object.freeze([
  Object.freeze({ id: "c08", label: "Ask the checker about C08", question: "Ask the QR checker what warning C08 on receipt 3 means." }),
  Object.freeze({ id: "policy", label: "What can't go in?", question: "Which receipts can't go into this claim, and why?" }),
  Object.freeze({ id: "remove", label: "Remove what can't go in", question: "Remove the receipts that can't go in." }),
  Object.freeze({ id: "exclude", label: "Exclude receipt 5", question: "Exclude receipt 5, it's a personal meal." }),
  Object.freeze({ id: "finalise", label: "Finalise", question: "Finalise the claim." }),
]);
export const DEMO_QUESTIONS = Object.freeze(DEMO_STEPS.map((s) => s.question));
const NOTE = "\n\n(Demo: the wording is scripted; the checks and results quoted are real.)";

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** Which agent is asking, from its system prompt. */
export function roleOf(system) {
  if (system.includes("on the QR Receipt Check website")) return "peer";
  if (system.includes("You help the Claim Desk assistant apply")) return "reviewer";
  if (system.includes("on the Claim Desk website")) return "caller";
  return "other";
}

/**
 * The script. call = {role, user, results}: the last user message and the tool results
 * since it. Returns {tool, args} or {text}. Every text is built from real tool results.
 */
export function decide(call) {
  const ask = String(call.user);
  if (call.role === "peer") {
    if (!call.results.length) {
      const qr = /([A-Za-z0-9+/]{40,}={0,2})/.exec(ask)?.[1];
      if (qr) return { tool: "website_check_invoice_qr", args: { qr_base64: qr } };
      return { tool: "website_describe_checks", args: { ids: ["C08"] } };
    }
    const r = parse(call.results.at(-1))?.result;
    if (r?.checks) {
      const c08 = r.checks.find((c) => c.id === "C08");
      return { text: `I ran check_invoice_qr on that QR: verdict ${r.verdict}. C08 ${c08?.status}: ${c08?.message} Format and consistency checks only; not a ZATCA validation and not tax advice.` };
    }
    return { text: `C08 means: ${r?.checks?.[0]?.meaning || JSON.stringify(r).slice(0, 200)}` };
  }
  if (call.role === "reviewer") {
    if (call.results.length === 0) return { tool: "website_get_expense_policy", args: {} };
    if (call.results.length === 1) return { tool: "website_list_receipts", args: {} };
    const list = parse(call.results[1])?.result;
    const lines = (list?.receipts || [])
      .filter((r) => !r.excluded && (["Fail", "Unreadable"].includes(r.verdict) || r.policy_flags.length))
      .map((r) => `- Receipt ${r.id} (${r.file}): ${[...r.failed_checks, ...r.policy_flags.map((f) => `${f.rule} ${f.message}`)].join("; ") || r.verdict}`);
    return { text: lines.join("\n") || "No receipt breaks the policy." };
  }
  if (call.role === "caller") {
    if (/QR checker|QR Receipt Check/i.test(ask)) {
      const id = Number(/receipt (\d+)/i.exec(ask)?.[1] || 3);
      if (call.results.length === 0) return { tool: "website_get_receipt", args: { id } };
      if (call.results.length === 1) {
        const r = parse(call.results[0])?.result;
        if (!r?.qr_base64) return { text: `Receipt ${id} has no readable QR, so there is nothing to ask the checker.${NOTE}` };
        return { tool: PEER_TOOL, args: { request: `Explain warning C08 for this QR: ${r.qr_base64}` } };
      }
      const raw = String(call.results[1]);
      if (/^The user declined/.test(raw)) return { text: `You declined, so QR Receipt Check was not contacted and received nothing. This page's own check of receipt ${id} still stands: its notes are in the receipt view.${NOTE}` };
      if (/^(Error|Skipped)/.test(raw)) return { text: `I could not get an answer from QR Receipt Check: ${raw.slice(0, 200)}${NOTE}` };
      const peer = parse(raw);
      return { text: `QR Receipt Check answered:\n\n${peer?.text ?? raw}${NOTE}` };
    }
    if (/can'?t go into|cannot go into/i.test(ask)) {
      if (call.results.length === 0) return { tool: "policy_reviewer", args: { request: "Which receipts can't go into this claim, and why?" } };
      const r = parse(call.results[0]);
      return { text: `These receipts can't go into the claim as they are:\n\n${r?.text ?? call.results[0]}${NOTE}` };
    }
    if (/^\s*remove the receipts that can'?t go in/i.test(ask)) return removeProblems(call);
    const ex = /exclude receipt (\d+)[, ]*(?:it'?s )?(.*)/i.exec(ask);
    if (ex) {
      if (call.results.length === 0) return { tool: "website_exclude_receipt", args: { id: Number(ex[1]), reason: (ex[2] || "personal").replace(/\.$/, "").slice(0, 200) } };
      const rec = parse(call.results[0]);
      if (rec?.status === "cancelled") return { text: "OK, I kept it. Nothing changed." };
      if (rec?.result?.ok) return { text: `Receipt ${ex[1]} is excluded (${rec.result.reason}).${NOTE}` };
      return { text: `I could not exclude it: ${rec?.result?.reason || rec?.error || call.results[0]}` };
    }
    if (/^\s*finali[sz]e\b/i.test(ask)) {
      if (call.results.length === 0) return { tool: "website_list_receipts", args: {} };
      if (call.results.length === 1) {
        const list = parse(call.results[0])?.result;
        if (!list) return { text: `I could not read the claim: ${String(call.results[0]).slice(0, 200)}` };
        if (list.final) return { text: `This claim is already final (${list.final.reference}).${NOTE}` };
        return { tool: "website_finalize_claim", args: { expected_total: Number(list.included_claimed_total_sar), expected_count: list.included_count, expected_version: list.version } };
      }
      const rec = parse(call.results[1]);
      if (rec?.status === "cancelled") return { text: "OK, not finalised. Nothing changed." };
      if (rec?.result?.ok) return { text: `Claim ${rec.result.reference} is final: ${rec.result.receipt_count} receipts, ${rec.result.included_total_sar} SAR included. Download the CSV in the claim panel.${NOTE}` };
      return { text: `I could not finalise it: ${rec?.result?.reason || rec?.error || call.results[1]}` };
    }
    if (/deductible/i.test(ask)) return { text: "I can't advise on VAT deductibility. This site checks format and consistency only; please ask an accountant." };
    return { text: `This demo has scripted answers for ${DEMO_QUESTIONS.length} questions:\n\n${DEMO_QUESTIONS.map((q) => `- ${q}`).join("\n")}\n\nTo ask anything else, use your own model: choose My model at the top of the page, then Connect with OpenRouter (free).` };
  }
  return { text: "This demo only knows Claim Desk's and QR Receipt Check's agents." };
}

/**
 * "Remove the receipts that can't go in": read the claim, then propose one exclusion at a
 * time (each opens the page's own dialog) for receipts that fail in a way the claimant can't
 * fix on the page: a duplicate (C12) or no readable QR (C01-C03). A wrong claimed amount
 * (C11) is fixable, so it is pointed out, not excluded.
 */
function removeProblems(call) {
  const list = parse(call.results[0])?.result;
  if (!call.results.length) return { tool: "website_list_receipts", args: {} };
  if (!list) return { text: `I could not read the claim: ${String(call.results[0]).slice(0, 200)}` };
  if (list.final) return { text: `This claim is already final (${list.final.reference}).` };
  const unfixable = (r) => r.failed_checks.some((id) => ["C01", "C02", "C03", "C12"].includes(id));
  const targets = list.receipts.filter((r) => !r.excluded && ["Fail", "Unreadable"].includes(r.verdict) && unfixable(r));
  const done = call.results.slice(1).map((raw, i) => ({ id: targets[i]?.id, rec: parse(raw) }));
  const next = targets[done.length];
  if (next) {
    const reason = next.failed_checks.includes("C12")
      ? `duplicate of ${/^receipt /i.test(String(next.duplicate_of)) ? next.duplicate_of : `receipt ${next.duplicate_of ?? "?"}`} (C12)`
      : "no readable QR code (C01); retake the photo";
    return { tool: "website_exclude_receipt", args: { id: next.id, reason } };
  }
  const lines = [];
  for (const d of done) {
    if (d.rec?.result?.ok) lines.push(`- Receipt ${d.id}: excluded (${d.rec.result.reason}).`);
    else if (d.rec?.status === "cancelled") lines.push(`- Receipt ${d.id}: you kept it.`);
    else lines.push(`- Receipt ${d.id}: not excluded (${d.rec?.result?.reason || d.rec?.error || "unknown"}).`);
  }
  for (const r of list.receipts.filter((x) => !x.excluded && x.failed_checks.includes("C11") && !unfixable(x))) {
    lines.push(`- Receipt ${r.id}: claimed ${r.claimed_sar} but the QR says ${r.qr_total_sar} (C11). Fix the claimed amount on the page; I can't change amounts.`);
  }
  return { text: `${lines.length ? lines.join("\n") : "Every receipt left can go in."}${NOTE}` };
}

/**
 * Answer one OpenAI-compatible request.
 *
 * :return: {status, type, body}; a chat completion streams as one SSE chunk.
 */
export function respond(method, urlPath, body) {
  if (method === "GET" && urlPath.endsWith("/models")) {
    return { status: 200, type: "application/json", body: JSON.stringify({ object: "list", data: [{ id: DEMO_MODEL_NAME, object: "model" }] }) };
  }
  if (method !== "POST" || !urlPath.endsWith("/chat/completions")) return { status: 404, type: "text/plain", body: "Not found" };
  const parsed = parse(body) || {};
  const messages = parsed.messages || [];
  const lastUser = messages.findLastIndex((m) => m.role === "user");
  const call = {
    role: roleOf(String(messages[0]?.content || "")),
    user: messages[lastUser]?.content ?? "",
    results: messages.slice(Math.max(lastUser, 0)).filter((m) => m.role === "tool").map((m) => String(m.content)),
  };
  const reply = decide(call);
  const delta = reply.tool
    ? { role: "assistant", tool_calls: [{ index: 0, id: `call_demo_${messages.length}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] }
    : { role: "assistant", content: reply.text };
  const chunk = { id: "scripted-demo", object: "chat.completion.chunk", model: DEMO_MODEL_NAME, choices: [{ index: 0, delta, finish_reason: reply.tool ? "tool_calls" : "stop" }] };
  return { status: 200, type: "text/event-stream", body: `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, role: call.role, reply };
}

/**
 * Answer requests to `routerBase` in this page instead of the network. Other requests
 * pass through untouched. Requests carrying an Authorization header are refused, so a
 * visitor's key can never be handed to the script.
 *
 * :param routerBase: Absolute URL of the scripted router, e.g. https://site/demo-model/v1.
 * :param options: {delayMs: pause per model call so the steps can be followed, onCall}.
 * :return: A function that removes the router.
 */
export function installDemoRouter(routerBase, { delayMs = 0, onCall = null, target = globalThis } = {}) {
  const base = String(routerBase).replace(/\/$/, "");
  const original = target.fetch;
  const routed = async (input, init = {}) => {
    const url = typeof input === "string" || input instanceof URL ? String(input) : input?.url;
    if (!url || !url.startsWith(`${base}/`)) return original(input, init);
    const method = String(init.method || input?.method || "GET").toUpperCase();
    const headers = new Headers(init.headers || input?.headers || {});
    if (headers.has("Authorization")) {
      return new Response("The scripted demo model takes no key.", { status: 400, headers: { "Content-Type": "text/plain" } });
    }
    const body = typeof init.body === "string" ? init.body : "";
    if (delayMs && method === "POST") {
      await new Promise((resolve, reject) => {
        const handle = setTimeout(resolve, delayMs);
        init.signal?.addEventListener?.("abort", () => { clearTimeout(handle); reject(init.signal.reason); }, { once: true });
      });
    }
    const out = respond(method, new URL(url).pathname, body);
    onCall?.({ method, path: new URL(url).pathname, role: out.role, reply: out.reply });
    return new Response(out.body, { status: out.status, headers: { "Content-Type": out.type, "X-Nsdeploy-LLM-Route": "mock" } });
  };
  routed.__demoRouter = base;
  target.fetch = routed;
  return () => { if (target.fetch === routed) target.fetch = original; };
}
