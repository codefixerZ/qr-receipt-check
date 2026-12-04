// Local cross-origin run (AC-39, AC-50 local): serve QR Receipt Check at
// http://127.0.0.1:8080/qr-receipt-check/ and Claim Desk at http://localhost:8081/ with
// Access-Control-Allow-Origin: * (tools/serve-static.mjs, like GitHub Pages), then run the
// spec repo's check_partner.mjs both ways and check headers on every public file.
// Reuses servers already running on those ports. Writes docs/check-partner-*.txt.
//
//   node tools/cross-origin-check.mjs [--target local|production]
import { spawn, spawnSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

import { APP, SKILL } from "./paths.mjs";
const target = process.argv.includes("--target") ? process.argv[process.argv.indexOf("--target") + 1] : "local";
const T = target === "production"
  ? { checker: "https://codefixerz.github.io/qr-receipt-check/", claims: "https://claim-desk-demo.github.io/" }
  : { checker: "http://127.0.0.1:8080/qr-receipt-check/", claims: "http://localhost:8081/" };
const children = [];

async function up(url) {
  try { return (await fetch(new URL("agent-manifest.json", url))).ok; } catch { return false; }
}

async function ensure(url, folder, port, base) {
  if (await up(url)) return;
  if (target === "production") throw new Error(`${url} is not reachable`);
  const child = spawn(process.execPath, [path.join(APP, "tools/serve-static.mjs"), path.join(APP, folder), "--port", String(port), "--base", base], { stdio: "ignore" });
  children.push(child);
  for (let i = 0; i < 50 && !(await up(url)); i++) await new Promise((r) => setTimeout(r, 100));
}

function checkPartner(args) {
  const run = spawnSync(process.execPath, [path.join(SKILL, "scripts/check_partner.mjs"), ...args], { encoding: "utf8" });
  return { status: run.status, out: `$ node check_partner.mjs ${args.join(" ")}\n${run.stdout}${run.stderr}exit ${run.status}\n` };
}

async function headers(base, files) {
  const lines = [];
  let ok = true;
  for (const f of files) {
    const res = await fetch(new URL(f, base), { headers: { Origin: "https://example.com" } });
    const acao = res.headers.get("access-control-allow-origin");
    const type = res.headers.get("content-type") || "";
    const jsOk = !/\.m?js$/.test(f) || /javascript/.test(type);
    const good = res.status === 200 && acao === "*" && jsOk;
    ok &&= good;
    lines.push(`${good ? "OK " : "BAD"} ${res.status} acao=${acao} type=${type} ${new URL(f, base).href}`);
  }
  return { ok, text: lines.join("\n") + "\n" };
}

let failed = false;
try {
  await ensure(T.checker, "site-checker", 8080, "/qr-receipt-check/");
  await ensure(T.claims, "site-claims", 8081, "/");
  const checkerNet = new URL("ksa_invoice_qr_check", T.checker).href;
  const claimsNet = new URL("claim_desk", T.claims).href;
  const a1 = checkPartner([checkerNet]);
  const a2 = checkPartner([checkerNet, "--origin", new URL(T.claims).origin]);
  const b1 = checkPartner([claimsNet]);
  const hA = await headers(T.checker, ["agent-manifest.json", "ksa_invoice_qr_check.network.json", "links.json", "agent-mcp.json", ".well-known/nsdeploy.json", "bridge/action-bridge.html", "bridge/agent-manifest.json", "bridge/bridge-actions.js", "runtime/index.js", "runtime/generated/graph.gen.mjs", "runtime/generated/validation.gen.mjs", "js/qrcheck-lib.js", "vendor/jsQR.js"]);
  const hB = await headers(T.claims, ["agent-manifest.json", "claim_desk.network.json", "links.json", "agent-mcp.json", ".well-known/nsdeploy.json", "bridge/action-bridge.html", "expense-policy.json", "runtime/index.js", "runtime/generated/graph.gen.mjs", "site-actions.js"]);
  const stamp = `# ${new Date().toISOString()} target=${target}\n`;
  mkdirSync(path.join(APP, "docs"), { recursive: true });
  writeFileSync(path.join(APP, "docs", `check-partner-A-${target}.txt`), stamp + a1.out + "\n" + a2.out + "\n# Headers (Origin: https://example.com)\n" + hA.text);
  writeFileSync(path.join(APP, "docs", `check-partner-B-${target}.txt`), stamp + b1.out + "\n# Headers (Origin: https://example.com)\n" + hB.text);
  for (const [name, r] of [["A (any caller)", a1], ["A from Claim Desk", a2], ["B (any caller)", b1]]) console.log(`check_partner ${name}: exit ${r.status}`);
  console.log(`headers A: ${hA.ok ? "OK" : "BAD"}\n${hA.text}headers B: ${hB.ok ? "OK" : "BAD"}\n${hB.text}`);
  failed = [a1, a2, b1].some((r) => r.status !== 0) || !hA.ok || !hB.ok;
} finally {
  for (const c of children) c.kill();
}
process.exit(failed ? 1 : 0);
