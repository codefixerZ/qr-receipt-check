// Claim Desk -> QR Receipt Check in the real runtime, with a scripted model (no AI, no
// network): consent before contact, exact-name resolution, peer on the caller's router and
// key, the shared bridge read, sly_data kept home, decline/offline/wrong-name failures,
// delegation to policy_reviewer, and confirmations of the desk's own actions.
// AC-20, AC-21, AC-22, AC-25..AC-31, AC-33, AC-38, AC-42..AC-44, AC-48 (logic), NF-02, NF-07.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setUp, runTurn, receipt, loadSamplePage, KEY, ROUTER, CHECKER, CLAIMS, PEER_URL, PEER_TOOL, FRONT_MODEL } from "./helpers/two-sites.mjs";
import { NOW } from "../shared/fixtures.mjs";

const SLY = { claimant_name: "Test Person", employee_id: "E-0001" };

/** Caller: read receipt 3, ask the checker about C08 with its QR, then answer. */
function peerScript(call) {
  if (call.role === "caller") {
    if (call.results.length === 0) return { tool: "website_get_receipt", args: { id: 3 } };
    if (call.results.length === 1) {
      const r = receipt(call.results[0]);
      return { tool: PEER_TOOL, args: { request: `Explain C08 for QR ${r.result.qr_base64}` } };
    }
    return { text: `CALLER_FINAL: ${call.results.at(-1)}` };
  }
  if (call.role === "peer") {
    if (call.results.length === 0) {
      const qr = /QR (\S+)/.exec(call.user)?.[1];
      return { tool: "website_check_invoice_qr", args: { qr_base64: qr } };
    }
    const r = receipt(call.results[0]);
    const c08 = r?.result?.checks?.find((c) => c.id === "C08");
    return { text: `PEER: verdict ${r?.result?.verdict}; C08 ${c08?.status}: ${c08?.message}` };
  }
  return { text: "unexpected role" };
}

function assertNoLeaks(setup, extra = []) {
  // NF-02: the key goes only to the router, only as the Authorization header.
  for (const r of setup.web.requests) {
    if (r.origin === new URL(ROUTER).origin) continue;
    assert.equal(r.authorization, false, `Authorization header sent to ${r.url}`);
    assert.equal(r.keySent, false, `key sent to ${r.url}`);
  }
  for (const r of setup.router.records) {
    if (r.call) assert.equal(r.authorization, `Bearer ${KEY}`);
    assert.ok(!String(r.body || "").includes(KEY), "key inside a request body");
    for (const secret of extra) assert.ok(!String(r.body || "").includes(secret), `"${secret}" reached a model request`);
  }
}

test("AC-25/26/29/44, NF-02/07: consent first, exact peer network, shared read in the bridge, caller's router and key, no claimant data", async () => {
  await loadSamplePage(NOW);
  const setup = await setUp(peerScript);
  const run = await runTurn(setup, "Ask the QR checker what warning C08 on receipt 3 means.", { slyData: SLY });
  assert.equal(run.error, null, run.error?.stack);
  // One card, labelled, naming the host and the request, before any contact with A.
  assert.equal(run.cards.length, 1);
  assert.equal(run.cards[0].peerLabel, "QR Receipt Check");
  assert.equal(run.cards[0].peerOrigin, new URL(CHECKER).host);
  assert.match(run.cards[0].requestText, /^Explain C08 for QR /);
  assert.equal(run.cards[0].checkerRequestsBefore, 0, "nothing reached the checker before Allow");
  // After Allow: manifest, exact network file, links, bridge.
  const paths = setup.web.requestsTo(CHECKER, null).map((r) => r.path);
  for (const p of ["/qr-receipt-check/agent-manifest.json", "/qr-receipt-check/ksa_invoice_qr_check.network.json", "/qr-receipt-check/links.json", "/qr-receipt-check/bridge/action-bridge.html"]) {
    assert.ok(paths.includes(p), `${p} not fetched: ${paths.join(", ")}`);
  }
  // Each bridge frame (catalog, then one per read) shares exactly the two pure reads.
  assert.ok(setup.web.frames.length >= 1);
  for (const frame of setup.web.frames) {
    assert.equal(frame.error, null);
    assert.equal(frame.sandbox, "allow-scripts allow-same-origin");
    assert.deepEqual([...frame.shared].sort(), ["check_invoice_qr", "describe_checks"]);
  }
  assert.deepEqual(setup.web.frames.flatMap((f) => f.executed || []), ["check_invoice_qr"]);
  // The peer ran in this tab on the caller's model with the key, offered only the shared reads.
  const peerCalls = setup.router.chats("peer");
  assert.ok(peerCalls.length >= 2);
  for (const r of peerCalls) {
    assert.equal(r.call.model, FRONT_MODEL);
    assert.deepEqual(r.call.tools.filter((t) => t.startsWith("website_")).sort(), ["website_check_invoice_qr", "website_describe_checks"]);
    assert.deepEqual(r.call.messages.map((m) => m.role).slice(0, 2), ["system", "user"], "peer gets no chat history");
  }
  // The answer came back through the tool-result path and cites the library's own result.
  assert.match(run.result.text, /PEER: verdict Warning; C08 warning: VAT 8.00 is not 15\/115/);
  // sly_data stays home: absent from every model request and redacted/empty at the peer.
  assertNoLeaks(setup, [SLY.claimant_name, SLY.employee_id]);
  const remote = run.trace.find((e) => e.kind === "remote_call" && e.phase === "start");
  assert.ok(remote, "remote_call traced");
  assert.ok(!JSON.stringify(remote).includes(SLY.claimant_name));
  assert.ok(!JSON.stringify(remote).includes(SLY.employee_id));
  // The caller's own requests never contain them either (sly_data is not prompt text).
  for (const r of setup.web.requestsTo(CHECKER, null)) assert.ok(!r.url.includes("Test"));
});

test("AC-27: Decline sends nothing to the checker and the agent is told", async () => {
  await loadSamplePage(NOW);
  const setup = await setUp(peerScript, { consent: "decline" });
  const run = await runTurn(setup, "Ask the QR checker what warning C08 on receipt 3 means.");
  assert.equal(run.error, null);
  assert.equal(setup.web.requestsTo(CHECKER, null).length, 0);
  assert.ok(run.result.text.includes(`The user declined to contact ${new URL(CHECKER).host}`), run.result.text);
});

test("AC-48 (logic): checker unreachable after Allow is reported as an error, not an answer", async () => {
  await loadSamplePage(NOW);
  const setup = await setUp(peerScript, { serveChecker: false });
  const run = await runTurn(setup, "Ask the QR checker what warning C08 on receipt 3 means.");
  assert.equal(run.error, null);
  assert.match(run.result.text, /Error from tool '.*'/);
  assert.ok(!/PEER:/.test(run.result.text));
});

test("AC-42: a network name that is not published fails with an exact-match error; no other network is used", async () => {
  await loadSamplePage(NOW);
  const { readFileSync } = await import("node:fs");
  const net = JSON.parse(readFileSync(new URL("../site-claims/claim_desk.network.json", import.meta.url), "utf8"));
  const wrong = `${CHECKER}/qr-receipt-check/ksa_qr`;
  const front = net.tools.find((t) => t.name === "claim_desk_assistant");
  front.tools = front.tools.map((t) => (t === PEER_URL ? wrong : t));
  net.link_labels = { [wrong]: "QR Receipt Check" };
  const setup = await setUp((call) => {
    if (call.role === "caller" && !call.results.length) return { tool: "qr_receipt_check_ksa_qr", args: { request: "What does C05 mean?" } };
    return { text: `FINAL ${call.results.at(-1) ?? ""}` };
  }, { replace: { [`${CLAIMS}/claim_desk.network.json`]: net } });
  const run = await runTurn(setup, "What does C05 mean?");
  assert.equal(run.error, null, run.error?.stack);
  assert.match(run.result.text, /Error from tool/);
  assert.match(run.result.text, /ksa_qr/);
  const paths = setup.web.requestsTo(CHECKER, null).map((r) => r.path);
  assert.ok(!paths.includes("/qr-receipt-check/ksa_invoice_qr_check.network.json"), "must not fall back to the published network");
  assert.equal(setup.router.chats("peer").length, 0);
});

test("AC-21/22: the front agent delegates to policy_reviewer, which reads the policy and the list; only listed receipts appear", async () => {
  await loadSamplePage(NOW);
  const setup = await setUp((call) => {
    if (call.role === "caller") {
      if (!call.results.length) return { tool: "policy_reviewer", args: { request: "Which receipts can't go into this claim, and why?" } };
      return { text: `FINAL ${call.results.at(-1)}` };
    }
    if (call.role === "reviewer") {
      if (call.results.length === 0) return { tool: "website_get_expense_policy", args: {} };
      if (call.results.length === 1) return { tool: "website_list_receipts", args: {} };
      const list = receipt(call.results[1]).result;
      const lines = list.receipts
        .filter((r) => !r.excluded && (["Fail", "Unreadable"].includes(r.verdict) || r.policy_flags.length))
        .map((r) => `receipt ${r.id}: ${[...r.failed_checks, ...r.policy_flags.map((f) => f.rule)].join(" ")}`);
      return { text: lines.join("; ") };
    }
    return { text: "?" };
  });
  const run = await runTurn(setup, "Which receipts can't go into this claim, and why?");
  assert.equal(run.error, null, run.error?.stack);
  assert.ok(run.trace.some((e) => e.kind === "agent" && e.phase === "start" && e.agent === "policy_reviewer") || setup.router.chats("reviewer").length > 0, "policy_reviewer ran");
  const reviewerAnswer = JSON.parse(run.result.text.replace(/^FINAL /, ""));
  assert.equal(reviewerAnswer.source.agent, "policy_reviewer");
  assert.equal(reviewerAnswer.text, "receipt 2: C11 P1; receipt 4: C12 P1; receipt 5: P2; receipt 6: C01 P1");
  const reviewerTools = setup.router.chats("reviewer")[0].call.tools;
  assert.ok(reviewerTools.includes("website_list_receipts") && reviewerTools.includes("website_get_expense_policy"));
});

test("AC-30/31: the agent's exclude_receipt waits for the dialog; 'Keep it' changes nothing and the agent gets 'cancelled'", async () => {
  const page = await loadSamplePage(NOW);
  const before = JSON.stringify(page.getState());
  const setup = await setUp((call) => {
    if (call.role === "caller" && !call.results.length) return { tool: "website_exclude_receipt", args: { id: 5, reason: "personal meal" } };
    return { text: `FINAL ${call.results.at(-1)}` };
  }, { confirm: async () => false });
  const run = await runTurn(setup, "Exclude receipt 5, it's personal.");
  assert.equal(run.confirms.length, 1);
  assert.deepEqual(run.confirms[0][0], { action: "exclude_receipt", description: run.confirms[0][0].description, origin: CLAIMS, effect: "irreversible", arguments: { id: 5, reason: "personal meal" } });
  assert.match(run.result.text, /"status":"cancelled"/);
  assert.equal(JSON.stringify(page.getState()), before);
});

test("AC-30: confirmed exclude_receipt runs once and the receipt is excluded", async () => {
  const page = await loadSamplePage(NOW);
  const setup = await setUp((call) => {
    if (call.role === "caller" && !call.results.length) return { tool: "website_exclude_receipt", args: { id: 5, reason: "personal meal" } };
    return { text: `FINAL ${call.results.at(-1)}` };
  }, { confirm: async () => true });
  const run = await runTurn(setup, "Exclude receipt 5, it's personal.");
  assert.match(run.result.text, /"status":"succeeded"/);
  assert.equal(page.receipts[4].excluded, true);
  assert.equal(page.receipts[4].excludeReason, "personal meal");
});

test("AC-33: bad arguments are refused by schema validation before any dialog", async () => {
  await loadSamplePage(NOW);
  const setup = await setUp((call) => {
    if (call.role === "caller" && !call.results.length) return { tool: "website_exclude_receipt", args: { id: 99, reason: "x" } };
    if (call.role === "caller" && call.results.length === 1) return { tool: "website_set_category", args: { id: 1, category: "jewellery" } };
    return { text: `FINAL ${call.results.join(" | ")}` };
  }, { confirm: async () => true });
  const run = await runTurn(setup, "Exclude receipt 99.");
  assert.equal(run.confirms.length, 0, "no dialog");
  assert.match(run.result.text, /Invalid arguments\.id/);
  assert.match(run.result.text, /Invalid arguments\.category/);
});

test("AC-38: a finalise that throws is reported 'unknown' and is not repeated", async () => {
  const page = await loadSamplePage(NOW);
  page.faultForTests = "simulated storage failure";
  const args = page.finalizeArgs();
  const setup = await setUp((call) => {
    if (call.role === "caller" && !call.results.length) return { tool: "website_finalize_claim", args };
    return { text: `FINAL ${call.results.at(-1)}` };
  }, { confirm: async () => true });
  const run = await runTurn(setup, "Finalise the claim.");
  assert.equal(run.confirms.length, 1);
  assert.match(run.result.text, /"status":"unknown"/);
  assert.match(page.finalizeUnknown, /simulated storage failure/);
  page.faultForTests = null;
  assert.equal(page.finalize(page.finalizeArgs()).ok, false, "a second attempt is refused until reload");
  assert.equal(page.final, null);
});

test("AC-36 via the runtime: a claim that changed between the read and the confirm is refused", async () => {
  const page = await loadSamplePage(NOW);
  const args = page.finalizeArgs();
  const setup = await setUp((call) => {
    if (call.role === "caller" && !call.results.length) return { tool: "website_finalize_claim", args };
    return { text: `FINAL ${call.results.at(-1)}` };
  }, {
    confirm: async () => {
      // The visitor edits a claimed amount while the dialog is open.
      page.setClaimed(2, "46.00");
      return true;
    },
  });
  const run = await runTurn(setup, "Finalise the claim.");
  assert.match(run.result.text, /The claim changed\. Review it again\./);
  assert.equal(page.final, null);
});

test("AC-26 / spec §4: the peer runs on the caller's model, never its own hint (peer hint served as a different model)", async () => {
  await loadSamplePage(NOW);
  const { readFileSync } = await import("node:fs");
  const peerNet = JSON.parse(readFileSync(new URL("../site-checker/ksa_invoice_qr_check.network.json", import.meta.url), "utf8"));
  peerNet.llm_config = { model_name: "peer-hint-model" };
  for (const t of peerNet.tools) t.llm_config = { model_name: "peer-hint-model" };
  const url = `${CHECKER}/qr-receipt-check/ksa_invoice_qr_check.network.json`;
  for (const [visitorModel, expected] of [["", FRONT_MODEL], ["visitor-picked-model", "visitor-picked-model"]]) {
    const setup = await setUp(peerScript, { replace: { [url]: peerNet } });
    const run = await runTurn(setup, "Ask the QR checker what warning C08 on receipt 3 means.", { visitorModel });
    assert.equal(run.error, null, run.error?.stack);
    const peerModels = new Set(setup.router.chats("peer").map((r) => r.call.model));
    assert.deepEqual([...peerModels], [expected], `visitor model "${visitorModel}"`);
    assert.notEqual(expected, "peer-hint-model");
  }
});

test("QA-08 / NF-17: a peer that accepts the connection and never answers fails the call instead of hanging", async () => {
  await loadSamplePage(NOW);
  const { AssistantMount } = await import("../shared/assistant-mount.js");
  const setup = await setUp(peerScript);
  // The checker's manifest never answers (a hanging server); the page's fetch guard (100 ms here) ends it.
  const web = setup.web;
  const load = web.load.bind(web);
  web.load = (url, from, init) => (url.origin === CHECKER
    ? new Promise((resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal.reason)))
    : load(url, from, init));
  const savedFetch = globalThis.fetch;
  const run = await (async () => {
    // runTurn installs the stub fetch; guard it the way the page does, with a short limit.
    const install = web.install.bind(web);
    web.install = () => { install(); delete globalThis.fetch.__peerGuard; AssistantMount.guardPeerFetch(CLAIMS, 100); };
    return runTurn(setup, "Ask the QR checker what warning C08 on receipt 3 means.");
  })();
  globalThis.fetch = savedFetch;
  assert.equal(run.error, null, run.error?.stack);
  assert.match(run.result.text, /Error from tool .*did not answer within 0 s|Error from tool .*did not answer/);
  assert.ok(!/PEER:/.test(run.result.text));
});

test("QA-07 / AC-47: when the agent hits max_steps, the chat gets a visible 'step limit' answer, not an empty one", async () => {
  await loadSamplePage(NOW);
  const { AssistantMount, STEP_LIMIT_TEXT } = await import("../shared/assistant-mount.js");
  // The caller keeps reading the list and never answers: 12 steps, then the runtime stops.
  const setup = await setUp((call) => (call.role === "caller" ? { tool: "website_list_receipts", args: {} } : { text: "x" }));
  const { Engine } = await import("../site-claims/runtime/engine.js");
  const original = Engine.prototype.runTurn;
  let raw = null;
  Engine.prototype.runTurn = async function (...args) {
    const res = await original.apply(this, args);
    raw = res.text;
    return res;
  };
  try {
    // Wrap the engine as the page does, by patching the instance in the harness.
    const run = await runTurnWrapped(setup, AssistantMount);
    assert.equal(raw, "", "the runtime itself returns an empty answer");
    assert.equal(run.result.text, STEP_LIMIT_TEXT);
    assert.equal(setup.router.chats("caller").length, 12);
  } finally {
    Engine.prototype.runTurn = original;
  }
});

async function runTurnWrapped(setup, AssistantMount) {
  const { Engine } = await import("../site-claims/runtime/engine.js");
  const proto = Engine.prototype.loadTop;
  Engine.prototype.loadTop = async function (...args) {
    const out = await proto.apply(this, args);
    if (!this.__wrapped) {
      this.__wrapped = true;
      AssistantMount.wrapStepLimit(this);
    }
    return out;
  };
  try {
    return await runTurn(setup, "Read the list forever.");
  } finally {
    Engine.prototype.loadTop = proto;
  }
}

test("O-R2-4: an empty reply that is not a step limit gets the 'empty answer' text, not the step-limit text", async () => {
  await loadSamplePage(NOW);
  const { AssistantMount, EMPTY_ANSWER_TEXT } = await import("../shared/assistant-mount.js");
  const setup = await setUp((call) => (call.role === "caller" && !call.results.length ? { tool: "website_list_receipts", args: {} } : { text: "" }));
  const run = await runTurnWrapped(setup, AssistantMount);
  assert.equal(run.result.text, EMPTY_ANSWER_TEXT);
  assert.equal(setup.router.chats("caller").length, 2);
});
