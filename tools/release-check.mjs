// Release guard (QA-01): refuse to ship a site whose published files point at a local
// address, or whose Claim Desk partner settings do not match the production checker.
// CI runs it after `configure --target production` and before the Pages upload.
//
//   node tools/release-check.mjs [--root <app copy>] [--target production]
// Exit 0 when clean; 1 and a list of problems otherwise.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { APP, SKILL, TARGETS, CHECKER_PATH } from "./paths.mjs";

/** Local or plain-http addresses that must never appear in a published file. */
export const LOCAL_URL = /\b(?:https?:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(?::\d+)?\b|\bhttp:\/\/(?!www\.w3\.org\/)/gi;
const SCANNED = /\.(html|json|hocon|js|mjs|css|txt|md)$/;
// The vendored runtime (pinned, byte-checked) and jsQR legitimately mention localhost in
// code that detects local development; they are verified separately.
const SKIP_DIRS = new Set(["runtime", "vendor", "node_modules"]);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(p, out);
    } else if (SCANNED.test(name)) out.push(p);
  }
  return out;
}

/**
 * Check one app tree.
 *
 * :param root: The app folder (holds site-checker/ and site-claims/).
 * :param target: "production" (default) or "local".
 * :return: A list of problems; empty when the tree can be shipped to that target.
 */
export function releaseProblems(root = APP, target = "production") {
  const problems = [];
  const t = TARGETS[target];
  for (const site of ["site-checker", "site-claims"]) {
    const dir = path.join(root, site);
    if (target === "production") {
      for (const file of walk(dir)) {
        const text = readFileSync(file, "utf8");
        for (const m of text.matchAll(LOCAL_URL)) {
          const line = text.slice(0, m.index).split("\n").length;
          problems.push(`${path.relative(root, file)}:${line}: local or plain-http address "${m[0]}"`);
        }
      }
    }
    for (const f of ["index.html", "agent-manifest.json", "links.json", ".nojekyll", "bridge/action-bridge.html", "conformance.html"]) {
      if (!existsSync(path.join(dir, f))) problems.push(`${site}/${f} is missing`);
    }
    // The runtime must be the pinned copy, byte for byte.
    const src = path.join(SKILL, "runtime");
    if (existsSync(src)) {
      for (const f of walkAll(src)) {
        const rel = path.relative(src, f);
        const ours = path.join(dir, "runtime", rel);
        if (!existsSync(ours) || !readFileSync(ours).equals(readFileSync(f))) problems.push(`${site}/runtime/${rel} differs from the pinned runtime`);
      }
    } else {
      problems.push(`pinned runtime not found at ${src} (set AGENTIC_WEB_REPO)`);
    }
  }
  // Claim Desk must call the checker of this target, everywhere it names it.
  const peerUrl = `${t.checkerOrigin}${CHECKER_PATH}ksa_invoice_qr_check`;
  const net = JSON.parse(readFileSync(path.join(root, "site-claims/claim_desk.network.json"), "utf8"));
  const front = net.tools.find((x) => x.name === "claim_desk_assistant");
  const peers = front.tools.filter((x) => /^https?:/.test(x));
  if (peers.length !== 1 || peers[0] !== peerUrl) problems.push(`claim_desk.network.json calls ${peers.join(", ") || "no partner"}, expected ${peerUrl}`);
  if (net.link_labels?.[peerUrl] !== "QR Receipt Check") problems.push(`claim_desk.network.json has no link label for ${peerUrl}`);
  const manifest = JSON.parse(readFileSync(path.join(root, "site-claims/agent-manifest.json"), "utf8"));
  if (JSON.stringify(manifest.allowed_peers) !== JSON.stringify([t.checkerOrigin])) problems.push(`allowed_peers is ${JSON.stringify(manifest.allowed_peers)}, expected ["${t.checkerOrigin}"]`);
  const html = readFileSync(path.join(root, "site-claims/index.html"), "utf8");
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1] || "";
  for (const d of ["connect-src", "frame-src"]) {
    const dir = csp.split(";").map((x) => x.trim()).find((x) => x.startsWith(`${d} `)) || "";
    if (!dir.split(/\s+/).includes(t.checkerOrigin)) problems.push(`Claim Desk CSP ${d} lacks ${t.checkerOrigin}`);
  }
  if (!html.includes(`id="checker-link" href="${t.checkerOrigin}${CHECKER_PATH}"`)) problems.push(`Claim Desk header link does not point at ${t.checkerOrigin}${CHECKER_PATH}`);
  return problems;
}

function walkAll(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walkAll(p, out);
    else out.push(p);
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const root = args.includes("--root") ? path.resolve(args[args.indexOf("--root") + 1]) : APP;
  const target = args.includes("--target") ? args[args.indexOf("--target") + 1] : "production";
  const problems = releaseProblems(root, target);
  if (problems.length) {
    console.error(`Release check FAILED for ${target} (${problems.length} problem(s)):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`Release check OK for ${target}: no local addresses; Claim Desk calls ${TARGETS[target].checkerOrigin}${CHECKER_PATH}ksa_invoice_qr_check.`);
}
