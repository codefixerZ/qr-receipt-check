// A scripted OpenAI-compatible router for clicking through the judge path in a real browser
// with no AI and no key: http://127.0.0.1:8791/v1. It plays the model for the Claim Desk,
// its policy reviewer and the QR Receipt Check peer, following the judge path questions.
// It logs each request's flags (never the Authorization value). Dev-only.
//
//   node tools/mock-router.mjs [--port 8791] [--log file.jsonl] [--status-429]
import http from "node:http";
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const port = Number(args.includes("--port") ? args[args.indexOf("--port") + 1] : 8791);
const log = args.includes("--log") ? args[args.indexOf("--log") + 1] : null;
const always429 = args.includes("--status-429");
const PEER_TOOL = "qr_receipt_check_ksa_invoice_qr_check";

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function decide(call) {
  const lastUser = String(call.user);
  if (call.role === "peer") {
    if (!call.results.length) {
      const qr = /([A-Za-z0-9+/]{40,}={0,2})/.exec(lastUser)?.[1];
      if (qr) return { tool: "website_check_invoice_qr", args: { qr_base64: qr } };
      return { tool: "website_describe_checks", args: { ids: ["C08"] } };
    }
    const r = parse(call.results.at(-1))?.result;
    if (r?.checks) {
      const c08 = r.checks.find((c) => c.id === "C08");
      return { text: `QR Receipt Check ran the checks: verdict ${r.verdict}. C08 ${c08?.status}: ${c08?.message} Format and consistency checks only. Not a ZATCA validation and not tax advice.` };
    }
    return { text: `C08 means: ${r?.checks?.[0]?.meaning || JSON.stringify(r).slice(0, 200)}` };
  }
  if (call.role === "reviewer") {
    if (call.results.length === 0) return { tool: "website_get_expense_policy", args: {} };
    if (call.results.length === 1) return { tool: "website_list_receipts", args: {} };
    const list = parse(call.results[1])?.result;
    const lines = (list?.receipts || [])
      .filter((r) => !r.excluded && (["Fail", "Unreadable"].includes(r.verdict) || r.policy_flags.length))
      .map((r) => `Receipt ${r.id} (${r.file}): ${[...r.failed_checks, ...r.policy_flags.map((f) => `${f.rule} ${f.message}`)].join("; ")}`);
    return { text: lines.join("\n") || "No receipt breaks the policy." };
  }
  if (call.role === "caller") {
    // The visitor's first message in this turn.
    const ask = lastUser;
    if (/QR checker/i.test(ask)) {
      const id = Number(/receipt (\d+)/i.exec(ask)?.[1] || 3);
      if (call.results.length === 0) return { tool: "website_get_receipt", args: { id } };
      if (call.results.length === 1) {
        const r = parse(call.results[0])?.result;
        return { tool: PEER_TOOL, args: { request: `Explain warning C08 for this QR: ${r?.qr_base64}` } };
      }
      const peer = parse(call.results[1]);
      return { text: `QR Receipt Check says: ${peer?.text ?? call.results[1]}` };
    }
    if (/can't go into|cannot go into/i.test(ask)) {
      if (call.results.length === 0) return { tool: "policy_reviewer", args: { request: "Which receipts can't go into this claim, and why?" } };
      const r = parse(call.results[0]);
      return { text: `These receipts can't go into the claim:\n\n${r?.text ?? call.results[0]}` };
    }
    const ex = /exclude receipt (\d+)[, ]*(?:it'?s )?(.*)/i.exec(ask);
    if (ex) {
      if (call.results.length === 0) return { tool: "website_exclude_receipt", args: { id: Number(ex[1]), reason: (ex[2] || "personal").replace(/\.$/, "").slice(0, 200) } };
      const rec = parse(call.results[0]);
      if (rec?.status === "cancelled") return { text: "OK, I kept it. Nothing changed." };
      if (rec?.result?.ok) return { text: `Receipt ${ex[1]} is excluded (${rec.result.reason}).` };
      return { text: `I could not exclude it: ${rec?.result?.reason || call.results[0]}` };
    }
    if (/deductible/i.test(ask)) return { text: "I can't advise on VAT deductibility. This site checks format and consistency only; please ask an accountant." };
    return { text: "(scripted router) Ask: \"Which receipts can't go into this claim, and why?\", \"Ask the QR checker what warning C08 on receipt 3 means.\" or \"Exclude receipt 5, it's a personal meal.\"" };
  }
  return { text: "(scripted router) unknown agent" };
}

function respond(method, path, headers, body) {
  if (method === "GET" && path.endsWith("/models")) return [200, "application/json", JSON.stringify({ object: "list", data: [{ id: "scripted-model", object: "model" }] })];
  if (method !== "POST" || !path.endsWith("/chat/completions")) return [404, "text/plain", "Not found"];
  if (always429) return [429, "application/json", JSON.stringify({ error: { message: "Rate limit exceeded: free-models-per-day", code: 429 } })];
  const parsed = JSON.parse(body);
  const messages = parsed.messages || [];
  const system = String(messages[0]?.content || "");
  const role = system.includes("on the QR Receipt Check website") ? "peer"
    : system.includes("You help the Claim Desk assistant apply") ? "reviewer"
      : system.includes("on the Claim Desk website") ? "caller" : "other";
  // For the caller, the visitor's message of this turn is the last user message.
  const user = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const call = { role, results: messages.slice(messages.findLastIndex((m) => m.role === "user")).filter((m) => m.role === "tool").map((m) => String(m.content)), user };
  const reply = decide(call);
  const delta = reply.tool
    ? { role: "assistant", tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: reply.tool, arguments: JSON.stringify(reply.args) } }] }
    : { role: "assistant", content: reply.text };
  const chunk = { id: "scripted", object: "chat.completion.chunk", model: parsed.model, choices: [{ index: 0, delta, finish_reason: reply.tool ? "tool_calls" : "stop" }] };
  if (log) appendFileSync(log, JSON.stringify({ t: new Date().toISOString(), role, model: parsed.model, tools: (parsed.tools || []).map((t) => t.function.name), reply: reply.tool || "text", bodyHasTestPerson: body.includes("Test Person") || body.includes("E-0001") }) + "\n");
  return [200, "text/event-stream", `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`];
}

http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS" };
    if (log) appendFileSync(log, JSON.stringify({ t: new Date().toISOString(), method: req.method, path: req.url, origin: req.headers.origin || null, authorization: req.headers.authorization ? "present" : "absent" }) + "\n");
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const [status, type, text] = respond(req.method, new URL(req.url, "http://x").pathname, req.headers, body);
    res.writeHead(status, { ...cors, "Content-Type": type });
    res.end(text);
  });
}).listen(port, "127.0.0.1", () => console.log(`Scripted router at http://127.0.0.1:${port}/v1`));
