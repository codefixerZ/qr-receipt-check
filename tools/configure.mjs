// Switch the Claim Desk's partner (QR Receipt Check) between the local and hosted origins,
// then rebuild both networks with the reference build script and --check.
// The checker lives under /qr-receipt-check/ in both, so the partner tool name
// (qr_receipt_check_ksa_invoice_qr_check) is the same and only the origin changes.
//
//   node tools/configure.mjs --target local|production [--root <app copy>] [--skill <agentify-website folder>]
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { APP, SKILL as DEFAULT_SKILL, TARGETS, CHECKER_PATH } from "./paths.mjs";
const args = process.argv.slice(2);
const target = args[args.indexOf("--target") + 1];
const skillIdx = args.indexOf("--skill");
const SKILL = skillIdx >= 0 ? args[skillIdx + 1] : DEFAULT_SKILL;
if (!TARGETS[target]) {
  console.error("Usage: node tools/configure.mjs --target local|production");
  process.exit(2);
}
const rootIdx = args.indexOf("--root");
const ROOT = rootIdx >= 0 ? path.resolve(args[rootIdx + 1]) : APP;
const to = TARGETS[target];
const others = Object.values(TARGETS).map((t) => t.checkerOrigin).filter((o) => o !== to.checkerOrigin);

function swap(file, fn) {
  const p = path.join(ROOT, file);
  const before = readFileSync(p, "utf8");
  const after = fn(before);
  if (after !== before) writeFileSync(p, after);
  console.log(`${after !== before ? "updated" : "unchanged"} ${file}`);
}
const replaceOrigins = (text) => others.reduce((t, o) => t.split(o).join(to.checkerOrigin), text);

swap("site-claims/claim_desk.hocon", replaceOrigins);
// The checker's one-line pairing cue links to Claim Desk of the same target.
const otherClaims = Object.values(TARGETS).map((t) => t.claimsOrigin).filter((o) => o !== to.claimsOrigin);
swap("site-checker/index.html", (text) => otherClaims.reduce((t, o) => t.split(`${o}/`).join(`${to.claimsOrigin}/`), text));
swap("site-claims/index.html", replaceOrigins);
swap("site-claims/agent-manifest.json", (t) => {
  const m = JSON.parse(t);
  m.allowed_peers = [to.checkerOrigin];
  // "Demo · no key": the default router is the scripted model in this tab (shared/demo-model.js),
  // marked mock; a visitor key switches the runtime to byok_router.
  m.llm_router = { base_url: `${to.claimsOrigin}/demo-model/v1`, mock: true, byok_router: "https://openrouter.ai/api/v1" };
  return JSON.stringify(m, null, 2) + "\n";
});

const build = (site, net) => {
  const run = spawnSync(process.execPath, [path.join(SKILL, "scripts/build_network.mjs"), path.join(ROOT, site, `${net}.hocon`), "--manifest", path.join(ROOT, site, "agent-manifest.json")], { encoding: "utf8" });
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  if (run.status !== 0) process.exit(run.status);
  const check = spawnSync(process.execPath, [path.join(SKILL, "scripts/build_network.mjs"), path.join(ROOT, site, `${net}.hocon`), "--manifest", path.join(ROOT, site, "agent-manifest.json"), "--check"], { encoding: "utf8" });
  process.stdout.write(check.stdout.split("\n").filter((l) => /OK|WARN|ERROR/.test(l)).join("\n") + "\n");
  if (check.status !== 0) process.exit(check.status);
};
build("site-checker", "ksa_invoice_qr_check");
build("site-claims", "claim_desk");
console.log(`Configured for ${target}: Claim Desk calls ${to.checkerOrigin}${CHECKER_PATH}ksa_invoice_qr_check`);
