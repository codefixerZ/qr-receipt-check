// Unit tests for the check library: every check, pass and negative cases (AC-03..AC-06,
// AC-11, AC-12, AC-13 copy drift, C11/C12 batch rules).
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  checkInvoiceQr, checkBatch, decodeBase64, encodeBase64, parseTlv, buildTlvBase64, parseTimestamp,
  parseAmountHalalas, claimedToHalalas, sha256Hex, describeChecks, verdictOf, LIB_VERSION, CHECK_IDS, DISCLAIMER, revealHidden,
} from "../shared/qrcheck-lib.js";
import { FIXTURES, NOW, SAMPLE_RECEIPTS, samplePayload, ZATCA_GUIDE_EXAMPLE } from "../shared/fixtures.mjs";

const APP = new URL("../", import.meta.url);

function statusOf(result, id) {
  return result.checks.find((c) => c.id === id)?.status;
}

for (const fx of FIXTURES) {
  test(`golden fixture ${fx.id}: ${fx.title}`, () => {
    const res = checkInvoiceQr(fx.payload, { now: NOW });
    assert.equal(res.verdict, fx.expect.verdict, JSON.stringify(res.checks, null, 1));
    for (const [id, status] of Object.entries(fx.expect.statuses)) {
      assert.equal(statusOf(res, id), status, `${id}: ${JSON.stringify(res.checks.find((c) => c.id === id))}`);
    }
    for (const [id, text] of Object.entries(fx.expect.message || {})) {
      assert.match(res.checks.find((c) => c.id === id).message, new RegExp(text));
    }
    if (fx.expect.seller) assert.equal(res.fields.seller_name, fx.expect.seller);
    if (fx.expect.phase2) {
      assert.equal(res.fields.phase2_present, true);
      assert.match(res.checks.find((c) => c.id === "C09").message, /signature not checked/);
    }
    assert.equal(res.lib_version, LIB_VERSION);
  });
}

test("AC-03: the fixtures cover every shipped check with a pass and a non-pass case", () => {
  const seen = new Map();
  for (const fx of FIXTURES) {
    for (const [id, status] of Object.entries(fx.expect.statuses)) {
      if (!seen.has(id)) seen.set(id, new Set());
      seen.get(id).add(status);
    }
  }
  for (const id of ["C01", "C02", "C03", "C04", "C05", "C06", "C07", "C08"]) {
    assert.ok(seen.get(id)?.has("pass"), `${id} has no passing fixture`);
    assert.ok([...seen.get(id)].some((s) => s !== "pass"), `${id} has no failing fixture`);
  }
});

test("AC-01: a valid Phase 1 payload passes and shows the 5 fields", () => {
  const res = checkInvoiceQr(FIXTURES[0].payload, { now: NOW });
  assert.equal(res.verdict, "Pass");
  assert.deepEqual(
    [res.fields.seller_name, res.fields.vat_number, res.fields.timestamp, res.fields.total, res.fields.vat],
    ["Desert Lark Fuel Station (demo)", "311111111100003", "2026-11-20T08:15:00Z", "115.00", "15.00"],
  );
  assert.equal(res.disclaimer, DISCLAIMER);
});

test("AC-05: non-base64 says 'This is not base64 text'; truncated TLV names the byte offset", () => {
  const a = checkInvoiceQr("hello world!", { now: NOW });
  assert.equal(a.verdict, "Unreadable");
  assert.match(a.checks[0].message, /^This is not base64 text/);
  const b = checkInvoiceQr(encodeBase64(Uint8Array.from([1, 5, 65, 66])), { now: NOW });
  assert.equal(statusOf(b, "C02"), "fail");
  assert.match(b.checks[1].message, /byte offset 0 .*5 bytes, but only 2/);
});

test("AC-06: VAT 20 on 100 is a C08 warning naming zero-rated/exempt; VAT 120 on 100 is a C07 fail", () => {
  const w = checkInvoiceQr(buildTlvBase64([[1, "A"], [2, "300000000000003"], [3, "2026-01-01T00:00:00Z"], [4, "100.00"], [5, "20.00"]]), { now: NOW });
  assert.equal(statusOf(w, "C08"), "warning");
  assert.match(w.checks.find((c) => c.id === "C08").message, /zero-rated or exempt/);
  const f = checkInvoiceQr(buildTlvBase64([[1, "A"], [2, "300000000000003"], [3, "2026-01-01T00:00:00Z"], [4, "100"], [5, "120"]]), { now: NOW });
  assert.equal(statusOf(f, "C07"), "fail");
});

test("ZATCA guide example decodes to its documented fields", () => {
  const res = checkInvoiceQr(ZATCA_GUIDE_EXAMPLE, { now: NOW });
  assert.deepEqual(res.fields, {
    seller_name: "Bobs Records", vat_number: "310122393500003", timestamp: "2022-04-25T15:30:00Z",
    total: "1000.00", vat: "150.00", phase2_present: false,
  });
});

test("base64: round trip, whitespace tolerated, wrong alphabet refused", () => {
  const raw = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) & 0xff);
  for (let n = 1; n < 8; n++) {
    const enc = encodeBase64(raw.slice(0, n * 37));
    assert.equal(enc, Buffer.from(raw.slice(0, n * 37)).toString("base64"));
    assert.deepEqual(decodeBase64(enc).bytes, raw.slice(0, n * 37));
  }
  assert.ok(decodeBase64("QUJD\nREVG").ok);
  assert.ok(decodeBase64("QUJDRA").ok, "missing padding is accepted");
  assert.equal(decodeBase64("QUJD-_").ok, false, "base64url alphabet is not ZATCA base64");
  assert.equal(decodeBase64("QQ===").ok, false);
  assert.equal(decodeBase64("Q").ok, false);
});

test("TLV parser: exact consumption, zero-length values, 255-byte values", () => {
  const ok = parseTlv(Uint8Array.from([1, 0, 2, 1, 51]));
  assert.ok(ok.ok);
  assert.deepEqual(ok.items.map((i) => [i.tag, i.length, i.offset]), [[1, 0, 0], [2, 1, 2]]);
  const long = new Uint8Array(257);
  long[0] = 8; long[1] = 255;
  assert.ok(parseTlv(long).ok);
  assert.throws(() => buildTlvBase64([[8, new Uint8Array(256)]]), /255/);
  assert.equal(parseTlv(new Uint8Array()).ok, false);
});

test("timestamps: zones, offsets and impossible values", () => {
  const z = parseTimestamp("2022-02-21T12:13:57Z");
  const local = parseTimestamp("2022-02-21T15:13:57");
  assert.equal(z.ms, local.ms, "no zone is Saudi local time, UTC+3");
  assert.equal(parseTimestamp("2022-02-21T15:13:57+03:00").ms, z.ms);
  assert.match(parseTimestamp("2022-02-21T15:13:57+03:00").variant, /numeric offset/);
  assert.equal(parseTimestamp("2022-02-21T12:13:57.123Z").ok, true);
  for (const bad of ["2022-13-01T00:00:00Z", "2022-02-29T00:00:00Z", "2022-02-21T24:00:00Z", "2022-02-21", "2022-02-21T12:13Z", ""]) {
    assert.equal(parseTimestamp(bad).ok, false, bad);
  }
  assert.equal(parseTimestamp("2024-02-29T00:00:00Z").ok, true, "leap day");
});

test("amounts: halalas without floating point error", () => {
  assert.equal(parseAmountHalalas("0.1"), 10);
  assert.equal(parseAmountHalalas("1000"), 100000);
  assert.equal(parseAmountHalalas("1000.05"), 100005);
  for (const bad of ["1,000.00", "1e3", ".50", "1.", "-1", " 1", "1.005", "١٠٠"]) assert.equal(parseAmountHalalas(bad), null, bad);
  assert.equal(claimedToHalalas(0.1 + 0.2), 30, "float noise from a tool call is tolerated");
  assert.equal(claimedToHalalas(1.005), null, "3 decimals are refused");
  assert.equal(claimedToHalalas(46), 4600);
  assert.equal(claimedToHalalas("46.5"), 4650);
  assert.equal(claimedToHalalas(-1), null);
});

test("C11: claimed total must equal the QR total, to the halala", () => {
  const p = FIXTURES[0].payload;
  assert.equal(statusOf(checkInvoiceQr(p, { now: NOW, claimedTotal: 115 }), "C11"), "pass");
  const off = checkInvoiceQr(p, { now: NOW, claimedTotal: 115.01 });
  assert.equal(statusOf(off, "C11"), "fail");
  assert.equal(off.verdict, "Fail");
  assert.match(off.checks.at(-1).message, /Claimed 115.01 SAR, but the QR total is 115.00 SAR/);
  assert.equal(statusOf(checkInvoiceQr(p, { now: NOW, claimedTotal: "abc" }), "C11"), "fail");
  assert.equal(statusOf(checkInvoiceQr(p, { now: NOW }), "C11"), undefined, "no claimed amount, no C11");
});

function sampleBatch(overrides = {}) {
  return SAMPLE_RECEIPTS.map((r, i) => ({
    id: i + 1, label: `receipt ${i + 1}`, payload: samplePayload(i),
    claimedTotal: Object.hasOwn(overrides, i + 1) ? overrides[i + 1] : r.claimed,
  }));
}

test("AC-09 sample pack: verdicts are Pass, Fail (C11), Warning, Fail (C12), Pass, Unreadable", () => {
  const rows = checkBatch(sampleBatch(), { now: NOW });
  assert.deepEqual(rows.map((r) => r.verdict), SAMPLE_RECEIPTS.map((r) => r.expect));
  assert.deepEqual(rows[1].failed, ["C11"]);
  assert.deepEqual(rows[2].warnings, ["C08"]);
  assert.deepEqual(rows[3].failed, ["C12"]);
  assert.equal(rows[5].checks[0].message, "No QR code found in this image.");
  assert.ok(rows.some((r) => /[؀-ۿ]/.test(r.fields.seller_name || "")), "one Arabic seller name");
});

test("AC-11: changing one claimed amount changes only that row's C11", () => {
  const before = checkBatch(sampleBatch(), { now: NOW });
  const after = checkBatch(sampleBatch({ 2: "46.00" }), { now: NOW });
  assert.equal(after[1].verdict, "Pass");
  assert.equal(statusOf(after[1], "C11"), "pass");
  for (const i of [0, 2, 3, 4, 5]) assert.deepEqual(after[i].checks, before[i].checks, `row ${i + 1} unchanged`);
});

test("AC-12: the second copy fails C12 and names the first; the first copy is not flagged", () => {
  const rows = checkBatch(sampleBatch(), { now: NOW });
  assert.equal(statusOf(rows[1], "C12"), "pass");
  assert.equal(rows[3].checks.find((c) => c.id === "C12").message, "Same as receipt 2.");
  assert.equal(rows[3].duplicate_of, "receipt 2");
});

test("C12: same VAT no. + timestamp + total is a duplicate even when the payload differs", () => {
  const a = buildTlvBase64([[1, "Shop A"], [2, "300000000000003"], [3, "2026-01-01T00:00:00Z"], [4, "115.00"], [5, "15.00"]]);
  const b = buildTlvBase64([[1, "Shop A (copy)"], [2, "300000000000003"], [3, "2026-01-01T00:00:00Z"], [4, "115.00"], [5, "15.00"]]);
  const c = buildTlvBase64([[1, "Shop A"], [2, "300000000000003"], [3, "2026-01-01T00:00:01Z"], [4, "115.00"], [5, "15.00"]]);
  const rows = checkBatch([
    { id: 1, label: "r1", payload: a, claimedTotal: "115" },
    { id: 2, label: "r2", payload: b, claimedTotal: "115" },
    { id: 3, label: "r3", payload: c, claimedTotal: "115" },
    { id: 4, label: "r4", payload: ` ${a}\n`, claimedTotal: "115" },
  ], { now: NOW });
  assert.deepEqual(rows.map((r) => r.duplicate_of), [null, "r1", null, "r1"]);
});

test("batch: missing claimed amount is a warning; unreadable rows get no C11/C12", () => {
  const rows = checkBatch([
    { id: 1, label: "r1", payload: FIXTURES[0].payload, claimedTotal: null },
    { id: 2, label: "r2", payload: null, readError: "No QR code found in this image." },
  ], { now: NOW });
  assert.equal(rows[0].verdict, "Warning");
  assert.equal(statusOf(rows[0], "C11"), "warning");
  assert.equal(rows[1].verdict, "Unreadable");
  assert.deepEqual(rows[1].checks.map((c) => c.id), ["C01"]);
});

test("verdict rule: Unreadable > Fail > Warning > Pass; info never counts", () => {
  assert.equal(verdictOf([{ id: "C02", status: "fail" }, { id: "C05", status: "fail" }]), "Unreadable");
  assert.equal(verdictOf([{ id: "C05", status: "fail" }, { id: "C08", status: "warning" }]), "Fail");
  assert.equal(verdictOf([{ id: "C08", status: "warning" }, { id: "C09", status: "info" }]), "Warning");
  assert.equal(verdictOf([{ id: "C09", status: "info" }]), "Pass");
});

test("sha256Hex matches node:crypto", () => {
  for (const s of ["", "abc", "a".repeat(55), "a".repeat(56), "a".repeat(64), "مقهى", "x".repeat(1000)]) {
    assert.equal(sha256Hex(s), createHash("sha256").update(s).digest("hex"), `len ${s.length}`);
  }
});

test("describe_checks catalogue lists C01..C12 with sources and the library version", () => {
  const all = describeChecks();
  assert.deepEqual(all.checks.map((c) => c.id), CHECK_IDS);
  assert.deepEqual(CHECK_IDS, ["C01", "C02", "C03", "C04", "C05", "C06", "C07", "C08", "C09", "C10", "C11", "C12"]);
  for (const c of all.checks) assert.ok(c.title && c.meaning && c.source, c.id);
  assert.deepEqual(describeChecks(["C05", "C99"]).checks.map((c) => c.id), ["C05"]);
  assert.equal(all.lib_version, LIB_VERSION);
});

test("AC-13: both sites carry byte-identical copies of the library (no drift)", () => {
  const src = readFileSync(new URL("shared/qrcheck-lib.js", APP));
  for (const site of ["site-checker", "site-claims"]) {
    assert.ok(src.equals(readFileSync(new URL(`${site}/js/qrcheck-lib.js`, APP))), `${site}/js/qrcheck-lib.js differs; run node tools/sync-lib.mjs`);
    assert.ok(readFileSync(new URL("shared/qr-decode.js", APP)).equals(readFileSync(new URL(`${site}/js/qr-decode.js`, APP))), `${site}/js/qr-decode.js differs`);
  }
});

test("no check message leaks the raw payload bytes (messages are bounded)", () => {
  for (const fx of FIXTURES) {
    for (const c of checkInvoiceQr(fx.payload, { now: NOW }).checks) assert.ok(c.message.length < 400, `${fx.id} ${c.id}`);
  }
});

test("QA-09: messages stay small on hostile input (2,048-char payload of unknown tags)", () => {
  const entries = [[1, "A"], [2, "300000000000003"], [3, "x".repeat(255)], [4, "9".repeat(200)], [5, "1"]];
  for (let t = 10; t < 400; t++) entries.push([t & 0xff, ""]);
  const payload = buildTlvBase64(entries).slice(0, 2048);
  const res = checkInvoiceQr(payload, { now: NOW });
  for (const c of res.checks) assert.ok(c.message.length <= 400, `${c.id}: ${c.message.length}`);
  const many = checkInvoiceQr(buildTlvBase64([[1, "A"], ...Array.from({ length: 300 }, (_, i) => [20 + (i % 200), ""])]), { now: NOW });
  const c03 = many.checks.find((c) => c.id === "C03");
  assert.match(c03.message, /and \d+ more/);
  assert.ok(c03.message.length < 400);
  // The whole result a peer agent receives stays bounded too.
  assert.ok(JSON.stringify(res).length < 4096, `${JSON.stringify(res).length} bytes`);
});

test("QA-10: hidden control and bidi characters in the seller name give a C04 warning and are shown as markers", () => {
  const spoof = buildTlvBase64([[1, "Cafe ‮00.0001 RAS"], [2, "300000000000003"], [3, "2026-01-01T00:00:00Z"], [4, "115.00"], [5, "15.00"]]);
  const res = checkInvoiceQr(spoof, { now: NOW });
  const c04 = res.checks.find((c) => c.id === "C04");
  assert.equal(c04.status, "warning");
  assert.match(c04.message, /⟨U\+202E⟩/);
  assert.equal(res.verdict, "Warning");
  assert.equal(revealHidden("Cafe ‮00.0001 RAS"), "Cafe ⟨U+202E⟩00.0001 RAS");
  const onlyControls = buildTlvBase64([[1, "\u0000‮"], [2, "300000000000003"], [3, "2026-01-01T00:00:00Z"], [4, "115.00"], [5, "15.00"]]);
  assert.equal(checkInvoiceQr(onlyControls, { now: NOW }).checks.find((c) => c.id === "C04").status, "fail");
  // Arabic text (with its normal right-to-left letters) is not flagged.
  assert.equal(checkInvoiceQr(FIXTURES[1].payload, { now: NOW }).checks.find((c) => c.id === "C04").status, "pass");
});

test("QA-17: C12 catches the same receipt re-encoded (115.0 vs 115.00; Z vs Saudi local time)", () => {
  const mk = (ts, total) => buildTlvBase64([[1, "Shop"], [2, "300000000000003"], [3, ts], [4, total], [5, "15.00"]]);
  const rows = checkBatch([
    { id: 1, label: "r1", payload: mk("2026-11-20T08:15:00Z", "115.00"), claimedTotal: "115" },
    { id: 2, label: "r2", payload: mk("2026-11-20T08:15:00Z", "115.0"), claimedTotal: "115" },
    { id: 3, label: "r3", payload: mk("2026-11-20T11:15:00", "115"), claimedTotal: "115" },
    { id: 4, label: "r4", payload: mk("2026-11-20T11:15:00", "116.00"), claimedTotal: "116" },
  ], { now: NOW });
  assert.deepEqual(rows.map((r) => r.duplicate_of), [null, "r1", "r1", null]);
});

test("R2-06: check sources cite primary documents, never internal project files", () => {
  const text = JSON.stringify(describeChecks());
  assert.ok(!/agenticweb-docs|SPIKES/.test(text));
  assert.match(describeChecks(["C10"]).checks[0].source, /Security Features Implementation Standards.*Detailed Technical Guidelines/);
});
