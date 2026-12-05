// Static conformance checks: the reference build script with --check (AC-51), the pinned
// runtime copy, public files, CSP and third-party scripts (AC-53, NF-03/04), secrets
// (NF-05), names, sample queries (AC-41), and the self-test on both runtime copies (AC-56).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runSelfTest } from "../shared/selftest.js";

import { APP, SKILL } from "../tools/paths.mjs";
import { releaseProblems } from "../tools/release-check.mjs";
const SITES = [
  { dir: "site-checker", net: "ksa_invoice_qr_check" },
  { dir: "site-claims", net: "claim_desk" },
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

for (const { dir, net } of SITES) {
  test(`AC-51: build_network.mjs --check passes for ${net} with no warnings`, () => {
    const run = spawnSync(process.execPath, [path.join(SKILL, "scripts/build_network.mjs"), path.join(APP, dir, `${net}.hocon`), "--manifest", path.join(APP, dir, "agent-manifest.json"), "--check"], { encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    // The one allowed warning: Claim Desk's partner_rules are rewritten for this domain
    // (QA-18); the template's text talks about bookings and numbers of people.
    const warnings = (run.stdout + run.stderr).split("\n").filter((l) => /WARNING|ERROR/.test(l));
    const allowed = net === "claim_desk" ? [/^WARNING: partner_rules differs from templates\/network\.hocon/] : [];
    for (const w of warnings) assert.ok(allowed.some((re) => re.test(w)), w);
    assert.match(run.stdout, /OK: these files are up to date/);
  });

  test(`${dir}: runtime/ is a byte-for-byte copy of the skill runtime (pinned at the spec repo commit)`, () => {
    const src = path.join(SKILL, "runtime");
    const files = walk(src).map((f) => path.relative(src, f)).sort();
    const ours = walk(path.join(APP, dir, "runtime")).map((f) => path.relative(path.join(APP, dir, "runtime"), f)).sort();
    assert.deepEqual(ours, files);
    for (const f of files) assert.ok(readFileSync(path.join(src, f)).equals(readFileSync(path.join(APP, dir, "runtime", f))), f);
  });

  test(`${dir}: public agent files exist and agree (manifest, network, links, bridge, .nojekyll)`, () => {
    const m = JSON.parse(readFileSync(path.join(APP, dir, "agent-manifest.json"), "utf8"));
    assert.equal(m.networks.length, 1);
    assert.equal(m.networks[0].name, net);
    assert.equal(m.networks[0].hocon, `./${net}.network.json`);
    assert.equal(m.peer_policy.mode, "closed");
    // Default inference (spec §4): Claim Desk's default router is the scripted demo model
    // in the page (mock, same origin, no key); a visitor key goes only to byok_router.
    // The checker keeps no default router.
    if (dir === "site-claims") {
      assert.equal(m.llm_router.mock, true);
      assert.equal(new URL(m.llm_router.base_url).pathname, "/demo-model/v1");
      assert.equal(m.llm_router.byok_router, "https://openrouter.ai/api/v1");
    } else {
      assert.equal(m.llm_router.mock, false);
    }
    assert.equal(m.deployment.mode, "static");
    assert.equal(m.actions.bridge, "./bridge/action-bridge.html");
    const links = JSON.parse(readFileSync(path.join(APP, dir, "links.json"), "utf8"));
    assert.deepEqual(links, { version: 1, networks: { [net]: {} } });
    for (const f of [`${net}.network.json`, "bridge/action-bridge.html", "bridge/agent-manifest.json", ".nojekyll", "agent-mcp.json", ".well-known/nsdeploy.json"]) {
      assert.ok(existsSync(path.join(APP, dir, f)), f);
    }
    // AC-41: at least 4 answerable sample queries plus 1 the site must decline.
    assert.ok(m.networks[0].sample_queries.length >= 5);
    assert.ok(m.networks[0].sample_queries.some((q) => /deductible/i.test(q)), "a query the site must decline");
  });

  test(`${dir}: every HTML page has a restrictive CSP and loads no script, style or font from another origin (AC-53, NF-03/04)`, () => {
    for (const file of readdirSync(path.join(APP, dir)).filter((f) => f.endsWith(".html"))) {
      const html = readFileSync(path.join(APP, dir, file), "utf8");
      const csp = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
      assert.ok(csp, `${file} has no CSP meta`);
      for (const d of ["default-src 'self'", "script-src 'self'", "base-uri 'none'", "object-src 'none'", "require-trusted-types-for 'script'", "trusted-types agentify-website"]) {
        assert.ok(csp.includes(d), `${file} CSP lacks ${d}`);
      }
      assert.ok(!/script-src[^;]*'unsafe-(inline|eval)'/.test(csp), `${file} allows unsafe scripts`);
      for (const m of html.matchAll(/<(?:script|link|img|iframe)\b[^>]*(?:src|href)="([^"]+)"/g)) {
        const url = m[1];
        assert.ok(!/^(https?:)?\/\//.test(url) || url.startsWith("http://127.0.0.1:8080/") || url.startsWith("https://codefixerz.github.io/"), `${file} loads ${url}`);
        if (!/^(https?:)?\/\//.test(url) && !url.startsWith("#")) assert.ok(existsSync(path.join(APP, dir, url.split("#")[0])), `${file}: ${url} is missing`);
      }
      assert.ok(!/<script>[^<]/.test(html), `${file} has an inline script`);
    }
  });
}

test("NF-05: no key-like strings in the app (sk-, sk-or-, otk_, AIza, gsk_, AQ.)", () => {
  const pattern = /\b(sk-(?:or-)?[A-Za-z0-9_-]{16,}|otk_[A-Za-z0-9_]{12,}|AIza[0-9A-Za-z_-]{20,}|gsk_[A-Za-z0-9]{20,}|AQ\.[A-Za-z0-9_-]{20,})/;
  const allowed = new Set(["sk-test-not-a-real-key", "sk-selftest-not-a-real-key"]);
  for (const file of walk(APP)) {
    if (/\.(png|jpe?g|woff2?)$/.test(file) || file.includes(`${path.sep}runtime${path.sep}`)) continue;
    const text = readFileSync(file, "utf8");
    const m = pattern.exec(text);
    if (m) assert.ok(allowed.has(m[1]), `${path.relative(APP, file)}: ${m[1].slice(0, 12)}…`);
  }
});

test("names: no 'Fatoora' or 'MyFatoorah' in any served page, manifest or network (OQ-4)", () => {
  for (const { dir } of SITES) {
    for (const file of walk(path.join(APP, dir))) {
      if (file.includes(`${path.sep}runtime${path.sep}`) || /\.(png|jpe?g)$/.test(file)) continue;
      assert.ok(!/fatoora/i.test(readFileSync(file, "utf8")), path.relative(APP, file));
    }
  }
  const checker = JSON.parse(readFileSync(path.join(APP, "site-checker/agent-manifest.json"), "utf8"));
  const desk = JSON.parse(readFileSync(path.join(APP, "site-claims/agent-manifest.json"), "utf8"));
  assert.equal(checker.brand, "QR Receipt Check");
  assert.equal(desk.brand, "Claim Desk");
});

test("the Claim Desk names its partner consistently: tools, link_labels, allowed_peers, CSP and page link", () => {
  const net = JSON.parse(readFileSync(path.join(APP, "site-claims/claim_desk.network.json"), "utf8"));
  const m = JSON.parse(readFileSync(path.join(APP, "site-claims/agent-manifest.json"), "utf8"));
  const front = net.tools.find((t) => t.name === "claim_desk_assistant");
  const peer = front.tools.find((t) => /^https?:/.test(t));
  assert.match(peer, /\/qr-receipt-check\/ksa_invoice_qr_check$/);
  assert.equal(net.link_labels[peer], "QR Receipt Check");
  const origin = new URL(peer).origin;
  assert.deepEqual(m.allowed_peers, [origin]);
  const html = readFileSync(path.join(APP, "site-claims/index.html"), "utf8");
  const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1];
  assert.match(csp, new RegExp(`connect-src [^;]*${origin.replace(/[.:/]/g, "\\$&")}`));
  assert.match(csp, new RegExp(`frame-src [^;]*${origin.replace(/[.:/]/g, "\\$&")}`));
  assert.ok(html.includes(`id="checker-link" href="${origin}/qr-receipt-check/"`));
  assert.match(front.instructions, /qr_receipt_check_ksa_invoice_qr_check/);
});

for (const { dir } of SITES) {
  test(`AC-45..47, AC-28, AC-56: the self-test stops all four cases with ${dir}'s runtime copy`, async () => {
    const { Engine } = await import(path.join(APP, dir, "runtime/engine.js"));
    const results = await runSelfTest(Engine);
    assert.deepEqual(results.map((r) => r.id), ["invalid-network", "cycle", "over-budget", "denied-origin"]);
    for (const r of results) assert.equal(r.ok, true, `${r.id}: ${r.shown}`);
    assert.match(results[0].shown, /failed validation/);
    assert.match(results[3].shown, /not in denied_net's allowed_peers/);
  });
}

test("QA-01: the release guard rejects the local configuration and accepts a production-configured copy", async () => {
  const { mkdtempSync, cpSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const committed = JSON.parse(readFileSync(path.join(APP, "site-claims/agent-manifest.json"), "utf8")).allowed_peers[0];
  const target = committed.startsWith("https://") ? "production" : "local";
  assert.deepEqual(releaseProblems(APP, target), [], `the committed ${target} tree is consistent`);
  const copy = mkdtempSync(path.join(tmpdir(), "release-"));
  try {
    for (const site of ["site-checker", "site-claims"]) cpSync(path.join(APP, site), path.join(copy, site), { recursive: true });
    for (const t of ["local", "production"]) {
      const run = spawnSync(process.execPath, [path.join(APP, "tools/configure.mjs"), "--target", t, "--root", copy], { encoding: "utf8" });
      assert.equal(run.status, 0, run.stdout + run.stderr);
      const problems = releaseProblems(copy, "production");
      if (t === "production") assert.deepEqual(problems, []);
      else {
        assert.ok(problems.some((p) => p.includes("127.0.0.1")), "local addresses are caught");
        assert.ok(problems.some((p) => p.includes("allowed_peers")), "wrong allowed_peers is caught");
      }
    }
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
});
