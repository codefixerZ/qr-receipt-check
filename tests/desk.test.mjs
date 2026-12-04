// Claim Desk page object, actions and dialogs: AC-10, AC-14, AC-30, AC-32..AC-37, AC-43,
// plus the checker's actions and bridge sharing (AC-39 shared reads, section 3.1 item 3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { ActionRegistry } from "../site-claims/runtime/actions.js";
import { ClaimDesk, csvCell, MAX_RECEIPTS, FINAL_REFUSAL, CHANGED_REFUSAL } from "../site-claims/js/desk-page.js";
import { definitions as deskDefinitions } from "../site-claims/site-actions.js";
import { DIALOGS, reviewDetails } from "../site-claims/js/desk-dialogs.js";
import { AssistantMount } from "../site-claims/js/assistant-mount.js";
import { definitions as checkerDefinitions } from "../site-checker/site-actions.js";
import { definitions as bridgeDefinitions } from "../site-checker/bridge/bridge-actions.js";
import { decodeFromBlob, NOT_IMAGE } from "../shared/qr-decode.js";
import { sha256Hex, LIB_VERSION, buildTlvBase64 } from "../shared/qrcheck-lib.js";
import { NOW } from "../shared/fixtures.mjs";
import { loadSamplePage, CLAIMS } from "./helpers/two-sites.mjs";

const require = createRequire(import.meta.url);
const jsQR = require("../site-claims/vendor/jsQR.js");
const json = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8"));

test("AC-10: 30 receipts per claim; the 31st is refused with the exact message and the first 30 are kept", () => {
  const desk = new ClaimDesk(null, () => NOW);
  const list = Array.from({ length: 31 }, (_, i) => ({ file: `r${i + 1}.png`, payload: null, readError: "No QR code found in this image." }));
  const res = desk.addReceipts(list);
  assert.equal(desk.receipts.length, MAX_RECEIPTS);
  assert.equal(res.added, 30);
  assert.deepEqual(res.refused, [{ file: "r31.png", reason: "Up to 30 receipts per claim" }]);
  assert.match(res.message, /^Up to 30 receipts per claim/);
  assert.equal(desk.receipts.at(-1).file, "r30.png");
  assert.equal(desk.addReceipts([{ file: "late.png", payload: null }]).added, 0);
});

test("AC-14: a non-image file is refused before decoding; other files are unaffected", async () => {
  const pdf = await decodeFromBlob(new Blob(["%PDF-1.4"], { type: "application/pdf" }), jsQR);
  assert.deepEqual(pdf, { ok: false, reason: NOT_IMAGE });
  assert.equal((await decodeFromBlob(new Blob(["x"], { type: "image/png" }), null)).ok, false, "missing reader fails closed");
});

test("AC-32: no agent tool changes page state without a dialog: no action is registered as 'write'", () => {
  for (const d of [...deskDefinitions(), ...checkerDefinitions(), ...bridgeDefinitions()]) {
    assert.notEqual(d.effect, "write", `${d.name} is a write and would run with no dialog`);
  }
  const changing = deskDefinitions().filter((d) => d.effect !== "read").map((d) => d.name).sort();
  assert.deepEqual(changing, ["exclude_receipt", "finalize_claim", "set_category"]);
  for (const name of changing) assert.ok(Object.hasOwn(DIALOGS, name), `${name} has a site dialog`);
  for (const d of checkerDefinitions()) assert.equal(d.effect, "read", `checker ${d.name}`);
});

test("every action registers in the runtime's registry (schema subset) and matches agentTools", () => {
  const cases = [
    ["site-claims", deskDefinitions(), json("../site-claims/agent-manifest.json")],
    ["site-checker", checkerDefinitions(), json("../site-checker/agent-manifest.json")],
  ];
  for (const [site, defs, manifest] of cases) {
    const registry = new ActionRegistry();
    for (const d of defs) registry.register({ base: "http://x.test", network: manifest.networks[0].name }, d);
    assert.deepEqual(defs.map((d) => d.name).sort(), [...manifest.actions.agentTools].sort(), site);
    for (const d of defs) {
      if (d.effect !== "read") assert.match(d.description, /only when the visitor asks/, `${d.name} description`);
    }
  }
});

test("AC-39 (shared reads): the checker's bridge shares exactly check_invoice_qr and describe_checks, read-only, with every origin", () => {
  const registry = new ActionRegistry();
  for (const d of bridgeDefinitions()) registry.register({ base: "http://x.test/qr-receipt-check", network: "ksa_invoice_qr_check" }, d);
  const entries = [...registry.entries.values()];
  assert.deepEqual(entries.map((e) => e.name).sort(), ["check_invoice_qr", "describe_checks"]);
  for (const e of entries) {
    assert.equal(e.effect, "read");
    assert.equal(e.availability, "bridge");
    assert.deepEqual(e.callerOrigins, ["*"]);
  }
  const bridgeManifest = json("../site-checker/bridge/agent-manifest.json");
  assert.equal(bridgeManifest.actions.module, "./bridge-actions.js");
});

test("checker actions: pure reads give the library's answer and do not touch page state", async () => {
  const { CheckerPage } = await import("../site-checker/js/checker-page.js");
  const before = JSON.stringify(CheckerPage.page.getResults());
  const [check, describe, pageResults] = checkerDefinitions();
  const res = check.execute({ qr_base64: "not base64!" });
  assert.equal(res.verdict, "Unreadable");
  assert.equal(describe.execute({ ids: ["C08"] }).checks[0].id, "C08");
  assert.equal(describe.execute({}).lib_version, LIB_VERSION);
  assert.equal(JSON.stringify(pageResults.execute()), before);
});

test("AC-30: dialog content names the receipt, reason, origin and exact arguments; buttons say what they do", async () => {
  await loadSamplePage(NOW);
  const mount = new AssistantMount({ dialogs: DIALOGS, reviewDetails });
  const content = mount.dialogContent({ action: "exclude_receipt", origin: CLAIMS, effect: "irreversible", arguments: { id: 5, reason: "personal meal" } });
  assert.equal(content.title, "Exclude this receipt from the claim?");
  assert.equal(content.confirm, "Exclude receipt");
  assert.equal(content.decline, "Keep it");
  assert.deepEqual(content.details, { Receipt: "Receipt 5 (receipt-5-dinner.png)", Reason: "personal meal", Site: CLAIMS });
  assert.equal(content.exact, `exclude_receipt on ${CLAIMS} (irreversible)\n{\n  "id": 5,\n  "reason": "personal meal"\n}`);
  const cat = mount.dialogContent({ action: "set_category", origin: CLAIMS, effect: "irreversible", arguments: { id: 3, category: "travel" } });
  assert.deepEqual(cat.details, { Receipt: "Receipt 3 (receipt-3-lunch.png)", From: "meals", To: "travel", Site: CLAIMS });
});

test("dialog refusals: the site's own check refuses with its reason and no dialog opens", async () => {
  await loadSamplePage(NOW);
  const mount = new AssistantMount({ dialogs: DIALOGS, reviewDetails });
  mount.defaultReview = async () => { throw new Error("runtime dialog must not open"); };
  globalThis.document = { URL: `${CLAIMS}/` };
  try {
    await assert.rejects(mount.review([{ action: "exclude_receipt", origin: CLAIMS, effect: "irreversible", arguments: { id: 7, reason: "x" } }]), /There is no receipt 7/);
    await assert.rejects(mount.review([{ action: "set_category", origin: CLAIMS, effect: "irreversible", arguments: { id: 1, category: "fuel" } }]), /already in fuel/);
    await assert.rejects(mount.review([{ action: "exclude_receipt", origin: CLAIMS, effect: "irreversible", arguments: { id: 1, reason: "   " } }]), /Give a short reason/);
    await assert.rejects(mount.review([
      { action: "exclude_receipt", origin: CLAIMS, effect: "irreversible", arguments: { id: 1, reason: "a" } },
      { action: "set_category", origin: CLAIMS, effect: "irreversible", arguments: { id: 1, category: "meals" } },
    ]), /needs its own confirmation/);
  } finally {
    delete globalThis.document;
  }
});

test("AC-34: the finalise dialog shows count, included total, excluded count and failing rows still included", async () => {
  const page = await loadSamplePage(NOW);
  page.exclude({ id: 5, reason: "personal meal" });
  const details = reviewDetails("finalize_claim", page.finalizeArgs());
  assert.deepEqual(details, {
    "Receipts included": "5",
    "Included total": "382.50 SAR",
    "Receipts excluded": "1",
    "Failed or unreadable receipts still included": "Warning: receipt 2, 4, 6",
    "Check library": `qrcheck-lib v${LIB_VERSION}`,
  });
});

test("AC-34/35: finalising locks the batch, gives CLM-YYYYMMDD-XXXX and a CSV with every column and a SHA-256 footer", async () => {
  const page = await loadSamplePage(NOW);
  page.exclude({ id: 5, reason: "personal, meal" });
  const res = page.finalize(page.finalizeArgs());
  assert.equal(res.ok, true);
  assert.match(res.reference, /^CLM-20261205-[0-9A-F]{4}$/);
  const lines = page.final.csv.trimEnd().split("\n");
  assert.equal(lines[0], "ref,receipt,file,seller,vat_number,timestamp,qr_total_sar,vat_sar,claimed_sar,verdict,failed_checks,category,excluded,exclude_reason");
  assert.equal(lines.length, 1 + 6 + 3);
  assert.equal(lines[2], `${res.reference},2,receipt-2-cafe.png,مقهى الواحة التجريبي,300000000000003,2026-11-21T19:40:12,46.00,6.00,64.00,Fail,C11,meals,no,`);
  assert.equal(lines[5], `${res.reference},5,receipt-5-dinner.png,Saffron Lane Kitchen (demo),322222222200003,2026-11-24T21:05:00Z,230.00,30.00,230.00,Pass,,meals,yes,"personal, meal"`);
  assert.equal(lines[6], `${res.reference},6,receipt-6-smudged.png,,,,,,57.50,Unreadable,C01,office_supplies,no,`);
  assert.equal(lines[7], `# Checks by qrcheck-lib v${LIB_VERSION}. Format and consistency checks only. Not a ZATCA validation and not tax advice.`);
  assert.equal(lines[8], "# Reference date is the UTC date of finalising (2026-12-05).");
  const rows = lines.slice(0, 7).join("\n") + "\n";
  assert.equal(lines[9], `# SHA-256 of the rows above: ${sha256Hex(rows)}`);
  assert.equal(res.rows_sha256, sha256Hex(rows));
});

test("CSV cells: formula-like seller names are neutralised and quotes escaped", () => {
  assert.equal(csvCell("=HYPERLINK(\"x\")"), "\"'=HYPERLINK(\"\"x\"\")\"");
  assert.equal(csvCell("+966"), "'+966");
  assert.equal(csvCell("a,b"), "\"a,b\"");
  assert.equal(csvCell("plain"), "plain");
});

test("AC-36: a stale version, count or total is refused with 'The claim changed. Review it again.' and nothing changes", async () => {
  const page = await loadSamplePage(NOW);
  const args = page.finalizeArgs();
  for (const bad of [{ ...args, expected_version: args.expected_version - 1 }, { ...args, expected_version: args.expected_version + 1 }, { ...args, expected_count: 5 }, { ...args, expected_total: 1 }]) {
    const res = page.finalize(bad);
    assert.equal(res.ok, false);
    assert.ok(res.reason.startsWith(CHANGED_REFUSAL), res.reason);
    assert.equal(page.final, null);
  }
  page.setClaimed(2, "46.00");
  assert.equal(page.finalize(args).reason, CHANGED_REFUSAL);
});

test("finalise refuses an empty claim, all-excluded claims and missing claimed amounts", () => {
  const desk = new ClaimDesk(null, () => NOW);
  assert.match(desk.checkFinalize({ expected_version: 0, expected_count: 1, expected_total: 0 }).reason, /no receipts/);
  desk.addReceipts([{ file: "a.png", payload: null, claimed: "" }]);
  assert.match(desk.checkFinalize(desk.finalizeArgs()).reason, /Enter a claimed amount for receipt 1/);
  desk.exclude({ id: 1, reason: "dup" });
  assert.match(desk.checkFinalize(desk.finalizeArgs()).reason, /Every receipt is excluded/);
});

test("AC-37: after finalising, every state change is refused with 'This claim is final'", async () => {
  const page = await loadSamplePage(NOW);
  page.finalize(page.finalizeArgs());
  const before = JSON.stringify(page.receipts);
  for (const res of [
    page.setCategory({ id: 1, category: "travel" }),
    page.exclude({ id: 1, reason: "x" }),
    page.setClaimed(1, "1.00"),
    page.addReceipts([{ file: "x.png", payload: null }]),
    page.finalize(page.finalizeArgs()),
    page.include(1),
  ]) {
    assert.equal(res.ok, false);
    assert.equal(res.reason, FINAL_REFUSAL);
  }
  assert.match(reviewDetails("exclude_receipt", { id: 1, reason: "x" }).refusal, /This claim is final/);
  assert.equal(JSON.stringify(page.receipts), before);
});

test("AC-43: claimant name and employee ID live only in sly_data; no network allow rule forwards them", () => {
  const desk = new ClaimDesk(null, () => NOW);
  desk.setClaimant("Test Person", "E-0001");
  assert.deepEqual(desk.slyData(), { claimant_name: "Test Person", employee_id: "E-0001" });
  assert.ok(!JSON.stringify(desk.getState()).includes("Test Person"), "not in list_receipts");
  const net = readFileSync(new URL("../site-claims/claim_desk.network.json", import.meta.url), "utf8");
  assert.ok(!/"allow"/.test(net), "no allow block in the network");
  assert.ok(!/claimant_name|employee_id/.test(net));
});

test("policy flags come from code: P1 for Fail/Unreadable, P2 caps, P3 age", async () => {
  const page = await loadSamplePage(NOW);
  const flags = Object.fromEntries(page.getState().receipts.map((r) => [r.id, r.policy_flags.map((f) => f.rule)]));
  assert.deepEqual(flags, { 1: [], 2: ["P1"], 3: [], 4: ["P1"], 5: ["P2"], 6: ["P1"] });
  page.clock = () => NOW + 120 * 86400000;
  page._rows = null;
  assert.ok(page.getState().receipts[0].policy_flags.some((f) => f.rule === "P3"));
});

test("AC-11/AC-12 at page level: editing one claimed amount re-checks it; list_receipts names the duplicate's original", async () => {
  const page = await loadSamplePage(NOW);
  assert.equal(page.getState().receipts[1].verdict, "Fail");
  assert.equal(page.setClaimed(2, "46.00").ok, true);
  const state = page.getState();
  assert.equal(state.receipts[1].verdict, "Pass");
  assert.equal(state.receipts[3].duplicate_of, "receipt 2");
  assert.equal(state.included_claimed_total_sar, "594.50");
  assert.equal(page.setClaimed(2, "4.567").ok, false);
});

test("QA-03: the CSV reference goes into column 1 only; 'REF' inside seller names, file names and reasons is kept", () => {
  const desk = new ClaimDesk(null, () => NOW);
  const payload = buildTlvBase64([[1, "AL REFAI CAFE (demo)"], [2, "300000000000003"], [3, "2026-11-21T10:00:00Z"], [4, "46.00"], [5, "6.00"]]);
  desk.addReceipts([
    { file: "REFUEL-receipt.png", payload, claimed: "46.00" },
    { file: "REF.png", payload: null, readError: "No QR code found in this image.", claimed: "1.00" },
  ]);
  desk.exclude({ id: 2, reason: "REFUND later" });
  const res = desk.finalize(desk.finalizeArgs());
  assert.equal(res.ok, true);
  const lines = desk.final.csv.split("\n");
  assert.equal(lines[1], `${res.reference},1,REFUEL-receipt.png,AL REFAI CAFE (demo),300000000000003,2026-11-21T10:00:00Z,46.00,6.00,46.00,Pass,,other,no,`);
  assert.ok(lines[2].startsWith(`${res.reference},2,REF.png,`));
  assert.ok(lines[2].endsWith(",yes,REFUND later"));
  assert.equal(desk.final.csv.split(res.reference).length - 1, 2, "the reference appears once per row, in column 1");
});

test("QA-10: hidden bidi characters in a seller name are shown as markers in the CSV", () => {
  const desk = new ClaimDesk(null, () => NOW);
  desk.addReceipts([{ file: "a.png", claimed: "115.00", payload: buildTlvBase64([[1, "Cafe \u202E00.0001 RAS"], [2, "300000000000003"], [3, "2026-11-21T10:00:00Z"], [4, "115.00"], [5, "15.00"]]) }]);
  desk.finalize(desk.finalizeArgs());
  assert.ok(desk.final.csv.includes("Cafe ⟨U+202E⟩00.0001 RAS"));
  assert.ok(!desk.final.csv.includes("\u202E"));
});

test("QA-04: a final claim is not wiped without confirmation; reset({discardFinal: true}) after the visitor confirms", async () => {
  const page = await loadSamplePage(NOW);
  page.finalize(page.finalizeArgs());
  const ref = page.final.reference;
  const refused = page.reset();
  assert.equal(refused.ok, false);
  assert.match(refused.reason, new RegExp(`${ref} is final`));
  assert.equal(page.final.reference, ref);
  assert.equal(page.receipts.length, 6);
  assert.equal(page.reset({ discardFinal: true }).ok, true);
  assert.equal(page.final, null);
  assert.equal(page.receipts.length, 0);
});

test("QA-06: the sample pack's answer is stable through 2027-02-28 and beyond (claim date fixed by the scenario)", async () => {
  const samples = json("../site-claims/samples/samples.json");
  assert.match(samples.claim_date, /^\d{4}-\d{2}-\d{2}$/);
  for (const when of [Date.UTC(2026, 11, 5), Date.UTC(2027, 0, 11), Date.UTC(2027, 1, 28), Date.UTC(2027, 11, 31)]) {
    const page = await loadSamplePage(when);
    page.setClaimDate(Date.parse(`${samples.claim_date}T12:00:00Z`));
    const flags = Object.fromEntries(page.getState().receipts.map((r) => [r.id, r.policy_flags.map((f) => f.rule)]));
    assert.deepEqual(flags, { 1: [], 2: ["P1"], 3: [], 4: ["P1"], 5: ["P2"], 6: ["P1"] }, new Date(when).toISOString());
    assert.equal(page.getState().claim_date, samples.claim_date);
  }
  // Without a claim date (a real upload), ages are measured on today.
  const page = await loadSamplePage(Date.UTC(2027, 1, 28));
  assert.ok(page.getState().receipts[0].policy_flags.some((f) => f.rule === "P3"));
});
