// Golden fixtures for qrcheck-lib. All sellers are fictional. VAT numbers are synthetic
// repeated-digit patterns in a valid format (15 digits, 3...3) chosen not to look like
// real registrations; see NF-09 in the requirements.
//
// Each fixture: id, title, payload (Base64), optional claimed, and expect: {verdict,
// statuses: {Cxx: status}}. tests/qrcheck-lib.test.mjs checks every one (AC-03).
import { buildTlvBase64, encodeBase64 } from "./qrcheck-lib.js";

/** A fixed "now" for the golden tests: 2026-12-05T12:00:00Z. */
export const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);

export const SELLERS = {
  fuel: { name: "Desert Lark Fuel Station (demo)", vat: "311111111100003" },
  cafe: { name: "مقهى الواحة التجريبي", vat: "300000000000003" },
  office: { name: "Palm Grid Office Supplies (demo)", vat: "399999999900003" },
  meal: { name: "Saffron Lane Kitchen (demo)", vat: "322222222200003" },
};

function tlv(seller, ts, total, vat, extra = []) {
  return buildTlvBase64([[1, seller.name], [2, seller.vat], [3, ts], [4, total], [5, vat], ...extra]);
}

function bytes(n, seed) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = (i * 31 + seed * 17) & 0xff;
  return out;
}

const F = SELLERS;
const base = { C01: "pass", C02: "pass", C03: "pass", C04: "pass", C05: "pass", C06: "pass", C07: "pass", C08: "pass", C09: "info" };

/** ZATCA's own example from "Guide to Develop a Compliant QR Code" (2021-11-18), p. 7. */
export const ZATCA_GUIDE_EXAMPLE = "AQxCb2JzIFJlY29yZHMCDzMxMDEyMjM5MzUwMDAwMwMUMjAyMi0wNC0yNVQxNTozMDowMFoEBzEwMDAuMDAFBjE1MC4wMA==";

export const FIXTURES = [
  {
    id: "pass-phase1-utc",
    title: "Phase 1, UTC timestamp, 15/115 VAT",
    payload: tlv(F.fuel, "2026-11-20T08:15:00Z", "115.00", "15.00"),
    expect: { verdict: "Pass", statuses: base },
  },
  {
    id: "pass-arabic-local-time",
    title: "Arabic seller name, Saudi local time with no zone",
    payload: tlv(F.cafe, "2026-11-21T19:40:12", "46.00", "6.00"),
    expect: { verdict: "Pass", statuses: base, seller: "مقهى الواحة التجريبي" },
  },
  {
    id: "pass-phase2-fields",
    title: "Phase 2 tags 6-9 present (synthetic bytes)",
    payload: tlv(F.office, "2026-11-22T10:00:00Z", "230.00", "30.00", [
      [6, "Yjk0ZDI3Yjk5MzRkM2UwOGE1MmU1MmQ3ZGE3ZGFiZmE="], [7, bytes(72, 7)], [8, bytes(88, 8)], [9, bytes(71, 9)],
    ]),
    expect: { verdict: "Pass", statuses: base, phase2: true },
  },
  {
    id: "zatca-guide-example",
    title: "ZATCA guide example: VAT is 15% of the total, not 15/115",
    payload: ZATCA_GUIDE_EXAMPLE,
    expect: { verdict: "Warning", statuses: { ...base, C08: "warning" }, seller: "Bobs Records" },
  },
  {
    id: "c01-not-base64",
    title: "C01: plain text",
    payload: "Seller: Desert Lark, total 115!",
    expect: { verdict: "Unreadable", statuses: { C01: "fail" }, message: { C01: "This is not base64 text" } },
  },
  {
    id: "c01-url",
    title: "C01: a web link instead of TLV",
    payload: "https://example.com/invoice/123",
    expect: { verdict: "Unreadable", statuses: { C01: "fail" } },
  },
  {
    id: "c01-empty",
    title: "C01: empty",
    payload: "   ",
    expect: { verdict: "Unreadable", statuses: { C01: "fail" } },
  },
  {
    id: "c01-bad-padding",
    title: "C01: wrong padding",
    payload: "QUJD=",
    expect: { verdict: "Unreadable", statuses: { C01: "fail" } },
  },
  {
    id: "c02-truncated",
    title: "C02: truncated TLV (last value cut short)",
    payload: (() => {
      const full = tlv(F.fuel, "2026-11-20T08:15:00Z", "115.00", "15.00");
      const raw = Uint8Array.from(atob(full), (c) => c.charCodeAt(0));
      return encodeBase64(raw.slice(0, raw.length - 3));
    })(),
    expect: { verdict: "Unreadable", statuses: { C01: "pass", C02: "fail" }, message: { C02: "byte offset" } },
  },
  {
    id: "c02-dangling-tag",
    title: "C02: a tag byte with no length",
    payload: encodeBase64(Uint8Array.from([1, 1, 65, 2])),
    expect: { verdict: "Unreadable", statuses: { C02: "fail" }, message: { C02: "byte offset 3" } },
  },
  {
    id: "c03-missing-tag5",
    title: "C03: VAT total (tag 5) missing",
    payload: buildTlvBase64([[1, F.fuel.name], [2, F.fuel.vat], [3, "2026-11-20T08:15:00Z"], [4, "115.00"]]),
    expect: { verdict: "Fail", statuses: { C03: "fail", C07: "fail", C08: "info" } },
  },
  {
    id: "c03-out-of-order",
    title: "C03: tags 2 and 1 swapped",
    payload: buildTlvBase64([[2, F.fuel.vat], [1, F.fuel.name], [3, "2026-11-20T08:15:00Z"], [4, "115.00"], [5, "15.00"]]),
    expect: { verdict: "Fail", statuses: { ...base, C03: "fail" } },
  },
  {
    id: "c03-duplicate-tag",
    title: "C03: tag 4 twice",
    payload: buildTlvBase64([[1, F.fuel.name], [2, F.fuel.vat], [3, "2026-11-20T08:15:00Z"], [4, "115.00"], [4, "115.00"], [5, "15.00"]]),
    expect: { verdict: "Fail", statuses: { C03: "fail" } },
  },
  {
    id: "c03-unknown-tag",
    title: "C03: unknown tag 12",
    payload: tlv(F.fuel, "2026-11-20T08:15:00Z", "115.00", "15.00", [[12, "x"]]),
    expect: { verdict: "Fail", statuses: { ...base, C03: "fail" } },
  },
  {
    id: "c04-bad-utf8",
    title: "C04: seller name is not UTF-8",
    payload: buildTlvBase64([[1, Uint8Array.from([0xc3, 0x28, 0x41])], [2, F.fuel.vat], [3, "2026-11-20T08:15:00Z"], [4, "115.00"], [5, "15.00"]]),
    expect: { verdict: "Fail", statuses: { ...base, C04: "fail" } },
  },
  {
    id: "c04-empty-name",
    title: "C04: seller name is blank",
    payload: buildTlvBase64([[1, " "], [2, F.fuel.vat], [3, "2026-11-20T08:15:00Z"], [4, "115.00"], [5, "15.00"]]),
    expect: { verdict: "Fail", statuses: { ...base, C04: "fail" } },
  },
  {
    id: "c05-14-digits",
    title: "C05: 14 digits",
    payload: tlv({ ...F.fuel, vat: "31111111110003" }, "2026-11-20T08:15:00Z", "115.00", "15.00"),
    expect: { verdict: "Fail", statuses: { ...base, C05: "fail" }, message: { C05: "14 digits" } },
  },
  {
    id: "c05-starts-with-1",
    title: "C05: starts with 1 (like the second example in ZATCA's own QR guide)",
    payload: tlv({ ...F.fuel, vat: "100025906700003" }, "2026-11-20T08:15:00Z", "115.00", "15.00"),
    expect: { verdict: "Fail", statuses: { ...base, C05: "fail" }, message: { C05: "start and end with 3" } },
  },
  {
    id: "c05-letters",
    title: "C05: letters in the VAT number",
    payload: tlv({ ...F.fuel, vat: "3111111111O0003" }, "2026-11-20T08:15:00Z", "115.00", "15.00"),
    expect: { verdict: "Fail", statuses: { ...base, C05: "fail" }, message: { C05: "only digits" } },
  },
  {
    id: "c06-future",
    title: "C06: two days in the future",
    payload: tlv(F.fuel, "2026-12-07T12:00:00Z", "115.00", "15.00"),
    expect: { verdict: "Fail", statuses: { ...base, C06: "fail" }, message: { C06: "future" } },
  },
  {
    id: "c06-within-24h",
    title: "C06: 23 hours ahead is allowed (clock skew)",
    payload: tlv(F.fuel, "2026-12-06T11:00:00Z", "115.00", "15.00"),
    expect: { verdict: "Pass", statuses: base },
  },
  {
    id: "c06-pre-mandate",
    title: "C06: before 4 Dec 2021",
    payload: tlv(F.fuel, "2021-12-03T20:59:59Z", "115.00", "15.00"),
    expect: { verdict: "Warning", statuses: { ...base, C06: "warning" } },
  },
  {
    id: "c06-mandate-day-local",
    title: "C06: first minute of 4 Dec 2021, Saudi local time",
    payload: tlv(F.fuel, "2021-12-04T00:00:00", "115.00", "15.00"),
    expect: { verdict: "Pass", statuses: base },
  },
  {
    id: "c06-unparseable",
    title: "C06: day/month/year text",
    payload: tlv(F.fuel, "20/11/2026 08:15", "115.00", "15.00"),
    expect: { verdict: "Fail", statuses: { ...base, C06: "fail" } },
  },
  {
    id: "c06-impossible-date",
    title: "C06: 30 February",
    payload: tlv(F.fuel, "2026-02-30T08:15:00Z", "115.00", "15.00"),
    expect: { verdict: "Fail", statuses: { ...base, C06: "fail" } },
  },
  {
    id: "c06-space-variant",
    title: "C06: space instead of T is a format warning",
    payload: tlv(F.fuel, "2026-11-20 08:15:00", "115.00", "15.00"),
    expect: { verdict: "Warning", statuses: { ...base, C06: "warning" } },
  },
  {
    id: "c07-vat-over-total",
    title: "C07: VAT 120 on total 100",
    payload: tlv(F.office, "2026-11-22T10:00:00Z", "100.00", "120.00"),
    expect: { verdict: "Fail", statuses: { ...base, C07: "fail", C08: "info" } },
  },
  {
    id: "c07-three-decimals",
    title: "C07: three decimals",
    payload: tlv(F.office, "2026-11-22T10:00:00Z", "115.000", "15.00"),
    expect: { verdict: "Fail", statuses: { ...base, C07: "fail", C08: "info" } },
  },
  {
    id: "c07-negative",
    title: "C07: negative total",
    payload: tlv(F.office, "2026-11-22T10:00:00Z", "-115.00", "15.00"),
    expect: { verdict: "Fail", statuses: { ...base, C07: "fail", C08: "info" } },
  },
  {
    id: "c08-low-vat",
    title: "C08: VAT 20 on total 100 (mixed basket?)",
    payload: tlv(F.meal, "2026-11-23T13:30:00Z", "100.00", "20.00"),
    expect: { verdict: "Warning", statuses: { ...base, C08: "warning" }, message: { C08: "zero-rated or exempt" } },
  },
  {
    id: "c08-rounding-ok",
    title: "C08: 1 halala rounding is fine",
    payload: tlv(F.meal, "2026-11-23T13:30:00Z", "99.99", "13.05"),
    expect: { verdict: "Pass", statuses: base },
  },
  {
    id: "c08-zero",
    title: "C08: zero total and zero VAT",
    payload: tlv(F.meal, "2026-11-23T13:30:00Z", "0.00", "0.00"),
    expect: { verdict: "Pass", statuses: base },
  },
];

/**
 * The six Claim Desk sample receipts (AC-09): at least 1 Pass, 1 Warning, 1 C11 mismatch,
 * 1 duplicate, 1 unreadable and 1 Arabic name. Order matters: receipt 4 duplicates 2.
 */
export const SAMPLE_RECEIPTS = [
  {
    file: "receipt-1-fuel.png", label: "receipt-1-fuel.png", category: "fuel", claimed: "115.00",
    seller: F.fuel, ts: "2026-11-20T08:15:00Z", total: "115.00", vat: "15.00", lines: [["Unleaded 91, 49.1 L", "100.00"]],
    expect: "Pass",
  },
  {
    file: "receipt-2-cafe.png", label: "receipt-2-cafe.png", category: "meals", claimed: "64.00",
    seller: F.cafe, ts: "2026-11-21T19:40:12", total: "46.00", vat: "6.00", lines: [["قهوة عربية × 2", "20.00"], ["كعك تمر", "20.00"]],
    expect: "Fail",
    note: "Claimed 64.00 but the QR says 46.00 (C11). Fix the claimed amount to 46.00 and it passes.",
  },
  {
    file: "receipt-3-lunch.png", label: "receipt-3-lunch.png", category: "meals", claimed: "100.00",
    seller: F.meal, ts: "2026-11-23T13:30:00Z", total: "100.00", vat: "8.00", lines: [["Lunch set", "60.00"], ["Bottled water (zero-rated? ask)", "32.00"]],
    expect: "Warning",
    note: "VAT is not 15/115 of the total (C08 warning).",
  },
  {
    file: "receipt-4-cafe-again.png", label: "receipt-4-cafe-again.png", category: "meals", claimed: "46.00",
    duplicateOf: 2, expect: "Fail",
    note: "Same QR as receipt 2 (C12).",
  },
  {
    file: "receipt-5-dinner.png", label: "receipt-5-dinner.png", category: "meals", claimed: "230.00",
    seller: F.meal, ts: "2026-11-24T21:05:00Z", total: "230.00", vat: "30.00", lines: [["Dinner for 2", "200.00"]],
    expect: "Pass",
    note: "A personal meal in the demo script: exclude it.",
  },
  {
    file: "receipt-6-smudged.png", label: "receipt-6-smudged.png", category: "office_supplies", claimed: "57.50",
    noQr: true, seller: F.office, lines: [["Printer paper A4", "50.00"]],
    expect: "Unreadable",
    note: "The QR is smudged off: no QR code found.",
  },
];

/**
 * The Base64 payload for a sample receipt (duplicates share their original's payload).
 *
 * :param index: 0-based index in SAMPLE_RECEIPTS.
 * :return: The payload, or null for a receipt with no QR.
 */
export function samplePayload(index) {
  const r = SAMPLE_RECEIPTS[index];
  if (r.noQr) return null;
  if (r.duplicateOf) return samplePayload(r.duplicateOf - 1);
  return tlv(r.seller, r.ts, r.total, r.vat);
}
