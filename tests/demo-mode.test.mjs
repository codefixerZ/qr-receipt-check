// "Demo · no key" (spike): the real runtime, with no key, runs Claim Desk on the manifest's
// default router, the scripted demo model in the page (shared/demo-model.js). The consent
// hook, the fetch of the checker's files, the bridge and check_invoice_qr are the real ones.
// A visitor key still switches to byok_router; the demo router never sees a key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadSamplePage, APP, CHECKER, CLAIMS, KEY } from "./helpers/two-sites.mjs";
import { NOW } from "../shared/fixtures.mjs";

const { installDemoRouter, respond } = await import(path.join(APP, "shared/demo-model.js"));
const manifest = JSON.parse(readFileSync(path.join(APP, "site-claims/agent-manifest.json"), "utf8"));
const { demoTurn, DEMO, SLY } = await import("./helpers/demo-turn.mjs");

test("demo: no key runs on the manifest's scripted default router, labelled mock", async () => {
  await loadSamplePage(NOW);
  const run = await demoTurn("");
  assert.equal(run.error, null, run.error?.stack);
  assert.equal(run.engine.mockLLM, true);
  assert.equal(run.engine.top.llm.baseUrl, manifest.llm_router.base_url);
  assert.equal(run.engine.top.llm.apiKey, "");
});

test("demo: consent first, real checker files, bridge runs check_invoice_qr, no key and no claimant data anywhere", async () => {
  await loadSamplePage(NOW);
  const run = await demoTurn("Ask the QR checker what warning C08 on receipt 3 means.");
  assert.equal(run.error, null, run.error?.stack);
  assert.equal(run.cards.length, 1, "exactly one consent card");
  assert.equal(run.cards[0].peerOrigin, new URL(CHECKER).host);
  assert.equal(run.cards[0].checkerRequestsBefore, 0, "nothing reached the checker before the decision");
  const paths = run.setup.web.requestsTo(CHECKER, null).map((r) => r.path);
  for (const p of ["/qr-receipt-check/agent-manifest.json", "/qr-receipt-check/ksa_invoice_qr_check.network.json", "/qr-receipt-check/bridge/action-bridge.html"]) {
    assert.ok(paths.includes(p), `${p} not fetched`);
  }
  assert.deepEqual(run.setup.web.frames.flatMap((f) => f.executed || []), ["check_invoice_qr"]);
  assert.match(run.result.text, /verdict Warning\. C08 warning: VAT 8\.00 is not 15\/115/);
  assert.match(run.result.text, /scripted/);
  // Every model call went to the demo router (caller and peer); none to a real provider.
  assert.ok(run.calls.some((c) => c.role === "caller") && run.calls.some((c) => c.role === "peer"));
  assert.equal(run.setup.router.records.length, 0);
  const models = run.trace.filter((e) => e.kind === "model_call" && e.phase === "end");
  assert.ok(models.length >= 4);
  for (const e of models) assert.equal(e.mock, true);
  for (const r of run.setup.web.requests) assert.equal(r.authorization, false, r.url);
  assert.ok(!JSON.stringify(run.trace.filter((e) => e.kind === "remote_call")).includes(SLY.employee_id));
});

test("demo: Decline sends nothing to the checker", async () => {
  await loadSamplePage(NOW);
  const run = await demoTurn("Ask the QR checker what warning C08 on receipt 3 means.", { consent: "decline" });
  assert.equal(run.error, null);
  assert.equal(run.cards.length, 1);
  assert.equal(run.setup.web.requestsTo(CHECKER, null).length, 0);
  assert.ok(!run.calls.some((c) => c.role === "peer"));
  assert.match(run.result.text, /^You declined, so QR Receipt Check was not contacted/);
});

test("demo: a visitor key switches to byok_router; the demo router is never called", async () => {
  await loadSamplePage(NOW);
  const run = await demoTurn("", { byokKey: KEY });
  assert.equal(run.error, null, run.error?.stack);
  assert.equal(run.engine.mockLLM, false);
  assert.equal(run.engine.top.llm.baseUrl, manifest.llm_router.byok_router);
  assert.equal(run.calls.length, 0);
});

test("demo router refuses any request that carries a key, and answers only its own path", async () => {
  const seen = [];
  const target = { fetch: async (input) => { seen.push(String(input)); return new Response("passed"); } };
  const remove = installDemoRouter(DEMO, { target });
  const keyed = await target.fetch(`${DEMO}/chat/completions`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` }, body: "{}" });
  assert.equal(keyed.status, 400);
  const other = await target.fetch(`${CLAIMS}/agent-manifest.json`);
  assert.equal(await other.text(), "passed");
  assert.deepEqual(seen, [`${CLAIMS}/agent-manifest.json`]);
  remove();
  assert.equal(respond("POST", "/x/v1/other", "{}").status, 404);
});
