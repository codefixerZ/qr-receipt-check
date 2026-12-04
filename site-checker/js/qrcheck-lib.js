// qrcheck-lib: deterministic format and consistency checks for Saudi simplified
// e-invoice QR codes (base64 of a Tag-Length-Value byte string).
//
// Source of truth: agenticweb-app/shared/qrcheck-lib.js. Each site keeps a byte-for-byte
// copy in js/qrcheck-lib.js (tools/sync-lib.mjs copies it; a test checks the copies).
//
// This module is pure: no DOM, no network, no clock unless the caller passes none.
// It runs the same in the browser, in the bridge frame and in Node tests.
//
// Format and consistency checks only. Not a ZATCA validation and not tax advice.
// Rule sources (primary ZATCA documents, zatca.gov.sa):
//   [SEC]  ZATCA Security Features Implementation Standards v1.2 (2023-05-19), section 4.1, pp. 25-26
//   [XML]  ZATCA E-Invoice XML Implementation Standard v1.2 (2023-05-19), BR-KSA-40 p. 55,
//          BR-DEC-13/14 p. 47, data types table p. 9
//   [QRG]  ZATCA "Guide to Develop a Compliant QR Code" (2021-11-18), pp. 3-8
//   [DTG]  ZATCA E-invoicing Detailed Technical Guidelines v2 (Nov 2022), QR tag table

export const LIB_VERSION = "1.1.1";
// 1.1.0 (QA-09, QA-10, QA-17): bounded messages; C04 warns on hidden control and
// text-direction characters; C12 compares the instant and the amount, not their spelling.
// 1.1.1: C10 cites the primary ZATCA documents (no internal document references).

/** Standard VAT rate since 2020-07-01, as a fraction of the VAT-inclusive total: 15/115. */
export const VAT_NUMERATOR = 15;
export const VAT_DENOMINATOR = 115;

/** Phase 1 mandate start, 2021-12-04 00:00 Saudi time (UTC+3). */
export const MANDATE_START_MS = Date.UTC(2021, 11, 3, 21, 0, 0);

/** How far in the future a timestamp may be, to allow for clock skew. */
export const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

/** Saudi Arabia is UTC+3 all year. A time with no zone is read as Saudi local time [XML]. */
export const KSA_OFFSET_MINUTES = 180;

export const STATUS = Object.freeze({
  PASS: "pass",
  WARNING: "warning",
  FAIL: "fail",
  INFO: "info",
});

export const VERDICT = Object.freeze({
  PASS: "Pass",
  WARNING: "Warning",
  FAIL: "Fail",
  UNREADABLE: "Unreadable",
});

export const DISCLAIMER = "Format and consistency checks only. Not a ZATCA validation and not tax advice.";

/** The check catalogue. describe_checks returns these entries. */
export const CHECK_CATALOGUE = Object.freeze({
  C01: {
    title: "Payload is base64 text",
    meaning: "The QR text must be Base64. Anything else (a web link, plain text, random digits) cannot be a compliant simplified-invoice QR.",
    failStatus: "fail (Unreadable)",
    source: "ZATCA Security Features Implementation Standards v1.2, section 4.1; ZATCA QR guide (2021) p. 14",
  },
  C02: {
    title: "TLV structure is well-formed",
    meaning: "The decoded bytes must be a run of items: 1 tag byte, 1 length byte (0-255), then exactly that many value bytes, with nothing left over and no separators.",
    failStatus: "fail (Unreadable)",
    source: "ZATCA Security Features Implementation Standards v1.2, section 4.1 (length is an unsigned 8-bit integer); ZATCA QR guide (2021) p. 8",
  },
  C03: {
    title: "Tags 1-5 present once, in order",
    meaning: "Seller name (1), VAT number (2), timestamp (3), total with VAT (4) and VAT total (5) must each appear exactly once, in that order. Only tags 6-9 may follow.",
    failStatus: "fail",
    source: "ZATCA Security Features Implementation Standards v1.2, Table 3 (QR code content TLV field definitions)",
  },
  C04: {
    title: "Seller name is readable UTF-8",
    meaning: "Tag 1 must be non-empty text in UTF-8. Arabic names are fine.",
    failStatus: "fail",
    source: "ZATCA Security Features Implementation Standards v1.2, section 4.1 (UTF-8 values)",
  },
  C05: {
    title: "VAT number format",
    meaning: "Tag 2 must be 15 digits, starting and ending with 3. No checksum is checked, and a well-formed number may still not belong to the seller.",
    failStatus: "fail",
    source: "ZATCA E-Invoice XML Implementation Standard v1.2, BR-KSA-40 (p. 55)",
  },
  C06: {
    title: "Timestamp is a sensible ISO 8601 date and time",
    meaning: "Tag 3 must be a date and time such as 2022-02-21T12:13:57Z (UTC) or 2022-02-21T15:13:57 (Saudi local time, no zone). A time more than 24 hours in the future fails; a time before 4 Dec 2021 is a warning.",
    failStatus: "fail (unparseable or future); warning (before the mandate, or a format variant)",
    source: "ZATCA Security Features Implementation Standards v1.2, Table 3 tag 3; E-Invoice XML Implementation Standard v1.2, data type 'Time' (p. 9)",
  },
  C07: {
    title: "Total and VAT are valid amounts",
    meaning: "Tags 4 and 5 must be decimal numbers of at least 0 with at most 2 decimals, and the VAT cannot be more than the VAT-inclusive total.",
    failStatus: "fail",
    source: "ZATCA E-Invoice XML Implementation Standard v1.2, data type 'Amount' (p. 9), BR-DEC-13 and BR-DEC-14",
  },
  C08: {
    title: "VAT is about 15/115 of the total",
    meaning: "At the standard 15% rate, the VAT is 15/115 of the VAT-inclusive total. A difference is only a warning: invoices that mix zero-rated or exempt items legitimately have less VAT.",
    failStatus: "warning",
    source: "Saudi VAT standard rate 15% since 2020-07-01; tolerance is 0.01 SAR + 0.5% for rounding",
  },
  C09: {
    title: "Phase 2 fields (tags 6-9)",
    meaning: "Phase 2 invoices add the invoice hash (6), the ECDSA signature (7), the public key (8) and, for simplified invoices, the CA signature (9). Their absence is not an error by itself. Their signature is not checked here.",
    failStatus: "info",
    source: "ZATCA Security Features Implementation Standards v1.2, Table 3",
  },
  C10: {
    title: "Phase 2 signature consistency (not in this version)",
    meaning: "Not checked. The primary ZATCA documents disagree on what tag 6 holds (raw 32-byte hash or its base64 text) and on the exact bytes tag 7 signs, so a check would not be reliable. Phase 2 fields are reported as present, signature not checked.",
    failStatus: "not checked",
    source: "ZATCA Security Features Implementation Standards v1.2, section 4.1 (tag 6 is 32 bytes) and Table 3 (tag 7 signs the XML hash), vs E-invoicing Detailed Technical Guidelines v2, pp. 58-61 (tag 6 = ds:DigestValue, tag 7 = ds:SignatureValue)",
  },
  C11: {
    title: "Claimed amount equals the QR total",
    meaning: "The amount the claimant typed must equal the QR's VAT-inclusive total, to the halala.",
    failStatus: "fail",
    source: "Expense claim rule of this tool",
  },
  C12: {
    title: "Not a duplicate in this batch",
    meaning: "The same QR payload, or the same VAT number, timestamp and total, must not appear twice in one batch. Only this batch is checked.",
    failStatus: "fail on the second and later copies",
    source: "Expense claim rule of this tool",
  },
});

export const CHECK_IDS = Object.freeze(Object.keys(CHECK_CATALOGUE));

/**
 * Characters that are invisible or reorder text: C0/C1 controls and DEL, Unicode bidi
 * embeddings and overrides (U+202A-U+202E) and isolates (U+2066-U+2069). In a seller name
 * they can make "...00.0001 RAS" display as "SAR 1000.00".
 */
export const HIDDEN_CHARS = /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/g;

/**
 * Show hidden characters as visible markers, such as "⟨U+202E⟩", for display and export.
 *
 * :param text: Any text.
 * :return: The text with each hidden character replaced.
 */
export function revealHidden(text) {
  return String(text ?? "").replace(HIDDEN_CHARS, (c) => `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}⟩`);
}

/** Longest value quoted inside a check message, so messages stay small (QA-09). */
export const MAX_QUOTED = 40;
/** At most this many problems are listed in one message; the rest are counted. */
export const MAX_LISTED = 5;

function clip(text) {
  const t = revealHidden(text);
  return t.length > MAX_QUOTED ? `${t.slice(0, MAX_QUOTED)}… (${t.length} characters)` : t;
}

function listSome(items) {
  if (items.length <= MAX_LISTED) return items.join("; ");
  return `${items.slice(0, MAX_LISTED).join("; ")}; and ${items.length - MAX_LISTED} more`;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_INDEX = (() => {
  const index = new Map();
  for (let i = 0; i < BASE64_ALPHABET.length; i++) index.set(BASE64_ALPHABET[i], i);
  return index;
})();

/**
 * Decode standard Base64 text (RFC 4648 alphabet). Whitespace and line breaks are ignored,
 * as QR readers sometimes add them. Padding may be left out, but if present it must be right.
 *
 * :param text: The QR text.
 * :return: {ok: true, bytes: Uint8Array} or {ok: false, reason}.
 */
export function decodeBase64(text) {
  if (typeof text !== "string") return { ok: false, reason: "This is not base64 text" };
  const clean = text.replace(/[\s]+/g, "");
  if (!clean.length) return { ok: false, reason: "This is not base64 text (it is empty)" };
  const match = /^([A-Za-z0-9+/]*)(=*)$/.exec(clean);
  if (!match) {
    const bad = [...clean].find((c) => !BASE64_INDEX.has(c) && c !== "=");
    return { ok: false, reason: `This is not base64 text (it contains "${clip(bad ?? "=")}")` };
  }
  const body = match[1];
  const pad = match[2].length;
  if (pad > 2 || (pad && (body.length + pad) % 4 !== 0) || body.length % 4 === 1) {
    return { ok: false, reason: "This is not base64 text (its length or padding is wrong)" };
  }
  const out = new Uint8Array(Math.floor((body.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let o = 0;
  for (const c of body) {
    buffer = (buffer << 6) | BASE64_INDEX.get(c);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buffer >> bits) & 0xff;
    }
  }
  return { ok: true, bytes: out.slice(0, o) };
}

/**
 * Encode bytes as standard Base64 with padding.
 *
 * :param bytes: A Uint8Array.
 * :return: The Base64 text.
 */
export function encodeBase64(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += BASE64_ALPHABET[(n >> 18) & 63] + BASE64_ALPHABET[(n >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_ALPHABET[(n >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? BASE64_ALPHABET[n & 63] : "=";
  }
  return out;
}

/**
 * Split bytes into TLV items: 1 tag byte, 1 length byte, then the value [SEC 4.1].
 *
 * :param bytes: The decoded payload.
 * :return: {ok: true, items} or {ok: false, items, offset, reason}. Each item has tag,
 *   length, offset (of its tag byte) and value (Uint8Array).
 */
export function parseTlv(bytes) {
  const items = [];
  let i = 0;
  if (!bytes.length) return { ok: false, items, offset: 0, reason: "The payload is empty after base64 decoding." };
  while (i < bytes.length) {
    if (i + 1 >= bytes.length) {
      return { ok: false, items, offset: i, reason: `Truncated TLV: the item at byte offset ${i} has a tag but no length byte.` };
    }
    const tag = bytes[i];
    const length = bytes[i + 1];
    const start = i + 2;
    if (start + length > bytes.length) {
      return {
        ok: false, items, offset: i,
        reason: `Truncated TLV: the item at byte offset ${i} (tag ${tag}) says its value is ${length} bytes, but only ${bytes.length - start} bytes are left.`,
      };
    }
    items.push({ tag, length, offset: i, value: bytes.slice(start, start + length) });
    i = start + length;
  }
  return { ok: true, items };
}

/**
 * Build a TLV payload. Used by tests and the fixture generator.
 *
 * :param entries: [[tag, value], ...] where value is a string (UTF-8) or a Uint8Array.
 * :return: The Base64 text.
 */
export function buildTlvBase64(entries) {
  const parts = [];
  for (const [tag, value] of entries) {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
    if (bytes.length > 255) throw new Error(`Tag ${tag} value is ${bytes.length} bytes; the 1-byte length allows 255.`);
    parts.push(tag & 0xff, bytes.length, ...bytes);
  }
  return encodeBase64(Uint8Array.from(parts));
}

function decodeUtf8(bytes) {
  try {
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
  } catch {
    return { ok: false, text: new TextDecoder("utf-8").decode(bytes) };
  }
}

function asciiText(bytes) {
  let s = "";
  for (const b of bytes) s += b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "�";
  return s;
}

/**
 * Parse a decimal amount with at most 2 decimals into halalas (integer hundredths).
 *
 * :param text: Such as "1000.00" or "150".
 * :return: The amount in halalas, or null when it is not a valid amount.
 */
export function parseAmountHalalas(text) {
  if (typeof text !== "string") return null;
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = m[2] ? Number(m[2].padEnd(2, "0")) : 0;
  return whole * 100 + frac;
}

/** Format halalas as "1,234.50 SAR"-free plain text "1234.50". */
export function formatHalalas(halalas) {
  const sign = halalas < 0 ? "-" : "";
  const abs = Math.abs(halalas);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

/**
 * Read a claimed amount the visitor typed or a tool passed, as halalas.
 *
 * :param value: A number such as 105.5 or a string such as "105.50".
 * :return: Halalas, or null when it is not an amount with at most 2 decimals.
 */
export function claimedToHalalas(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    const halalas = Math.round(value * 100);
    if (Math.abs(halalas - value * 100) > 1e-6) return null;
    return halalas;
  }
  if (typeof value === "string") return parseAmountHalalas(value.trim());
  return null;
}

/**
 * Parse the tag 3 timestamp.
 *
 * Accepted [SEC Table 3, XML data type Time]: YYYY-MM-DDTHH:MM:SS with optional fraction,
 * then "Z" (UTC) or no zone (Saudi local time). Format variants that ZATCA's documents do
 * not show (a space instead of "T", or a numeric offset) still parse but give a warning.
 *
 * :param text: The tag 3 value.
 * :return: {ok: true, ms, variant: null|string, zone} or {ok: false}.
 */
export function parseTimestamp(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})([T ])(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/.exec(text);
  if (!m) return { ok: false };
  const [, y, mo, d, sep, h, mi, s, frac, zone] = m;
  const year = Number(y), month = Number(mo), day = Number(d);
  const hour = Number(h), minute = Number(mi), second = Number(s);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return { ok: false };
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return { ok: false };
  let offsetMinutes = KSA_OFFSET_MINUTES;
  let zoneLabel = "Saudi local time (no zone)";
  const variants = [];
  if (sep === " ") variants.push("a space instead of \"T\"");
  if (zone === "Z") {
    offsetMinutes = 0;
    zoneLabel = "UTC";
  } else if (zone) {
    const zm = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    const mins = Number(zm[2]) * 60 + Number(zm[3]);
    if (Number(zm[2]) > 14 || Number(zm[3]) > 59) return { ok: false };
    offsetMinutes = zm[1] === "-" ? -mins : mins;
    zoneLabel = `offset ${zone}`;
    variants.push(`a numeric offset (${zone}) instead of "Z" or no zone`);
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute, second, frac ? Math.floor(Number(`0${frac}`) * 1000) : 0)
    - offsetMinutes * 60000;
  return { ok: true, ms, zone: zoneLabel, variant: variants.length ? variants.join(" and ") : null };
}

function check(id, status, message) {
  return { id, status, message };
}

/**
 * Work out the verdict from the checks [requirements 5.3]: Unreadable if C01 or C02 fail;
 * else Fail if any fail; else Warning if any warning; else Pass.
 *
 * :param checks: The list of {id, status}.
 * :return: One of VERDICT.
 */
export function verdictOf(checks) {
  if (checks.some((c) => (c.id === "C01" || c.id === "C02") && c.status === STATUS.FAIL)) return VERDICT.UNREADABLE;
  if (checks.some((c) => c.status === STATUS.FAIL)) return VERDICT.FAIL;
  if (checks.some((c) => c.status === STATUS.WARNING)) return VERDICT.WARNING;
  return VERDICT.PASS;
}

function emptyFields() {
  return { seller_name: null, vat_number: null, timestamp: null, total: null, vat: null, phase2_present: false };
}

/**
 * Run checks C01-C09 (and C11 when a claimed total is given) on one QR payload.
 *
 * :param payload: The QR text (Base64).
 * :param options: {claimedTotal?: number|string, now?: number (ms)}.
 * :return: {verdict, checks, fields, lib_version, payload_bytes_hex_length}. fields hold
 *   decoded values as text, or null when unreadable. The model never computes the verdict.
 */
export function checkInvoiceQr(payload, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const checks = [];
  const fields = emptyFields();
  const result = () => ({
    verdict: verdictOf(checks),
    checks,
    fields,
    lib_version: LIB_VERSION,
    disclaimer: DISCLAIMER,
  });

  // C01
  const decoded = decodeBase64(payload);
  if (!decoded.ok) {
    checks.push(check("C01", STATUS.FAIL, decoded.reason + "."));
    return result();
  }
  checks.push(check("C01", STATUS.PASS, `Base64 text, ${decoded.bytes.length} bytes after decoding.`));

  // C02
  const tlv = parseTlv(decoded.bytes);
  if (!tlv.ok) {
    checks.push(check("C02", STATUS.FAIL, tlv.reason));
    return result();
  }
  checks.push(check("C02", STATUS.PASS, `${tlv.items.length} TLV items; every byte is used.`));

  // C03
  const items = tlv.items;
  const problems = [];
  const counts = new Map();
  for (const item of items) counts.set(item.tag, (counts.get(item.tag) || 0) + 1);
  for (let t = 1; t <= 5; t++) {
    const n = counts.get(t) || 0;
    if (n === 0) problems.push(`tag ${t} is missing`);
    else if (n > 1) problems.push(`tag ${t} appears ${n} times`);
  }
  for (const item of items) {
    if (item.tag < 1 || item.tag > 9) problems.push(`unknown tag ${item.tag} at byte offset ${item.offset}`);
  }
  for (let t = 6; t <= 9; t++) if ((counts.get(t) || 0) > 1) problems.push(`tag ${t} appears ${counts.get(t)} times`);
  if (!problems.length) {
    const firstFive = items.slice(0, 5).map((i) => i.tag).join(",");
    if (firstFive !== "1,2,3,4,5") problems.push(`tags 1-5 are out of order (found ${items.map((i) => i.tag).join(", ")})`);
  }
  checks.push(problems.length
    ? check("C03", STATUS.FAIL, `Required fields: ${listSome(problems)}.`)
    : check("C03", STATUS.PASS, "Tags 1-5 appear once each, in order."));
  const byTag = new Map();
  for (const item of items) if (!byTag.has(item.tag)) byTag.set(item.tag, item);

  // C04 seller name
  const t1 = byTag.get(1);
  if (!t1) {
    checks.push(check("C04", STATUS.FAIL, "No seller name (tag 1)."));
  } else {
    const name = decodeUtf8(t1.value);
    fields.seller_name = name.text;
    const hidden = name.ok ? name.text.match(HIDDEN_CHARS) || [] : [];
    if (!name.ok) checks.push(check("C04", STATUS.FAIL, "The seller name (tag 1) is not valid UTF-8 text."));
    else if (!name.text.replace(HIDDEN_CHARS, "").trim()) checks.push(check("C04", STATUS.FAIL, "The seller name (tag 1) is empty."));
    else if (hidden.length) {
      const codes = [...new Set(hidden.map((c) => revealHidden(c)))].slice(0, MAX_LISTED).join(" ");
      checks.push(check("C04", STATUS.WARNING, `The seller name (tag 1) contains ${hidden.length} hidden control or text-direction character(s) (${codes}). They can change how the name displays; they are shown as markers here.`));
    } else checks.push(check("C04", STATUS.PASS, "Seller name is readable text."));
  }

  // C05 VAT number
  const t2 = byTag.get(2);
  if (!t2) {
    checks.push(check("C05", STATUS.FAIL, "No VAT number (tag 2)."));
  } else {
    const vat = asciiText(t2.value);
    fields.vat_number = vat;
    if (/^3\d{13}3$/.test(vat)) checks.push(check("C05", STATUS.PASS, "15 digits, starting and ending with 3."));
    else if (!/^\d+$/.test(vat)) checks.push(check("C05", STATUS.FAIL, "The VAT number (tag 2) must contain only digits."));
    else if (vat.length !== 15) checks.push(check("C05", STATUS.FAIL, `The VAT number (tag 2) has ${vat.length} digits; it must have 15.`));
    else checks.push(check("C05", STATUS.FAIL, "The VAT number (tag 2) must start and end with 3."));
  }

  // C06 timestamp
  const t3 = byTag.get(3);
  if (!t3) {
    checks.push(check("C06", STATUS.FAIL, "No timestamp (tag 3)."));
  } else {
    const text = asciiText(t3.value);
    fields.timestamp = text;
    const ts = parseTimestamp(text);
    if (!ts.ok) {
      checks.push(check("C06", STATUS.FAIL, `The timestamp (tag 3) "${clip(text)}" is not an ISO 8601 date and time such as 2022-02-21T12:13:57Z.`));
    } else if (ts.ms > now + FUTURE_SLACK_MS) {
      checks.push(check("C06", STATUS.FAIL, `The timestamp (tag 3) ${clip(text)} is more than 24 hours in the future.`));
    } else if (ts.ms < MANDATE_START_MS) {
      checks.push(check("C06", STATUS.WARNING, `The timestamp (tag 3) ${clip(text)} is before 4 Dec 2021, when QR codes became mandatory.`));
    } else if (ts.variant) {
      checks.push(check("C06", STATUS.WARNING, `The timestamp (tag 3) parses, but uses ${ts.variant}. ZATCA's documents show 2022-02-21T12:13:57Z or a Saudi local time with no zone.`));
    } else {
      checks.push(check("C06", STATUS.PASS, `Valid date and time (${ts.zone}).`));
    }
  }

  // C07 amounts
  const t4 = byTag.get(4);
  const t5 = byTag.get(5);
  let totalH = null;
  let vatH = null;
  if (!t4 || !t5) {
    checks.push(check("C07", STATUS.FAIL, `Missing ${!t4 ? "the total (tag 4)" : "the VAT total (tag 5)"}.`));
  } else {
    const totalText = asciiText(t4.value);
    const vatText = asciiText(t5.value);
    fields.total = totalText;
    fields.vat = vatText;
    totalH = parseAmountHalalas(totalText);
    vatH = parseAmountHalalas(vatText);
    if (totalH === null) checks.push(check("C07", STATUS.FAIL, `The total (tag 4) "${clip(totalText)}" is not an amount of at least 0 with at most 2 decimals.`));
    else if (vatH === null) checks.push(check("C07", STATUS.FAIL, `The VAT total (tag 5) "${clip(vatText)}" is not an amount of at least 0 with at most 2 decimals.`));
    else if (vatH > totalH) checks.push(check("C07", STATUS.FAIL, `The VAT (${formatHalalas(vatH)}) is more than the VAT-inclusive total (${formatHalalas(totalH)}).`));
    else checks.push(check("C07", STATUS.PASS, "Total and VAT are valid amounts."));
  }
  const amountsOk = checks.at(-1).id === "C07" && checks.at(-1).status === STATUS.PASS;

  // C08 VAT maths
  if (amountsOk) {
    // Expected VAT in halalas, exact rational: total * 15 / 115.
    const expected = (totalH * VAT_NUMERATOR) / VAT_DENOMINATOR;
    const tolerance = 1 + 0.005 * expected;
    const diff = Math.abs(vatH - expected);
    const expectedText = formatHalalas(Math.round(expected));
    if (diff <= tolerance) {
      checks.push(check("C08", STATUS.PASS, `VAT ${formatHalalas(vatH)} matches 15/115 of ${formatHalalas(totalH)} (${expectedText}).`));
    } else {
      checks.push(check("C08", STATUS.WARNING,
        `VAT ${formatHalalas(vatH)} is not 15/115 of the total ${formatHalalas(totalH)} (expected about ${expectedText}). This is normal if the invoice has zero-rated or exempt items; otherwise ask the seller.`));
    }
  } else {
    checks.push(check("C08", STATUS.INFO, "Not checked, because the amounts are not valid (C07)."));
  }

  // C09 phase 2
  const p2 = [6, 7, 8, 9].filter((t) => counts.has(t));
  fields.phase2_present = p2.length > 0;
  if (!p2.length) {
    checks.push(check("C09", STATUS.INFO, "No Phase 2 fields (tags 6-9). Not an error by itself: Phase 2 is rolled out to taxpayers in waves."));
  } else {
    checks.push(check("C09", STATUS.INFO, `Phase 2 fields present (tags ${p2.join(", ")}), signature not checked. This does not prove ZATCA received the invoice.`));
  }

  // C11 claimed amount (optional here; the batch always runs it)
  if (options.claimedTotal !== undefined && options.claimedTotal !== null && options.claimedTotal !== "") {
    checks.push(claimedCheck(options.claimedTotal, totalH));
  }
  return result();
}

/**
 * C11: compare a claimed amount with the QR total.
 *
 * :param claimed: The claimed amount (number or text).
 * :param totalH: The QR total in halalas, or null when unreadable.
 * :return: The C11 check.
 */
export function claimedCheck(claimed, totalH) {
  const claimedH = claimedToHalalas(claimed);
  if (claimedH === null) return check("C11", STATUS.FAIL, "The claimed amount is not an amount of at least 0 with at most 2 decimals.");
  if (totalH === null) return check("C11", STATUS.FAIL, `Claimed ${formatHalalas(claimedH)} SAR, but the QR has no valid total to compare with.`);
  if (claimedH !== totalH) {
    return check("C11", STATUS.FAIL, `Claimed ${formatHalalas(claimedH)} SAR, but the QR total is ${formatHalalas(totalH)} SAR.`);
  }
  return check("C11", STATUS.PASS, `Claimed amount equals the QR total (${formatHalalas(totalH)} SAR).`);
}

/**
 * Check a batch of receipts: each receipt's own checks, C11 against its claimed amount, and
 * C12 duplicates within the batch.
 *
 * :param receipts: [{id, label, payload|null, readError?: string, claimedTotal?: number|string|null}].
 *   A receipt with no payload (no QR found) is Unreadable, with readError as the C01 message.
 * :param options: {now?: number}.
 * :return: The receipts in the same order, each with verdict, checks, fields, failed (IDs),
 *   payload_sha256, duplicate_of (label or null).
 */
export function checkBatch(receipts, options = {}) {
  const seenHash = new Map();
  const seenKey = new Map();
  const rows = [];
  for (const receipt of receipts) {
    let res;
    if (typeof receipt.payload !== "string" || !receipt.payload.trim()) {
      const checks = [check("C01", STATUS.FAIL, receipt.readError || "No QR code found in this image.")];
      res = { verdict: VERDICT.UNREADABLE, checks, fields: emptyFields(), lib_version: LIB_VERSION, disclaimer: DISCLAIMER };
    } else {
      res = checkInvoiceQr(receipt.payload, { now: options.now });
    }
    const readable = res.verdict !== VERDICT.UNREADABLE;
    // C11
    if (readable) {
      const totalH = parseAmountHalalas(res.fields.total ?? "");
      if (receipt.claimedTotal === undefined || receipt.claimedTotal === null || receipt.claimedTotal === "") {
        res.checks.push(check("C11", STATUS.WARNING, "No claimed amount entered yet."));
      } else {
        res.checks.push(claimedCheck(receipt.claimedTotal, totalH));
      }
    }
    // C12
    let duplicateOf = null;
    let payloadHash = null;
    if (readable) {
      const bytes = decodeBase64(receipt.payload).bytes;
      payloadHash = sha256Hex(bytes);
      const f = res.fields;
      // Same receipt, maybe spelled differently: compare the instant (ms) and the amount
      // (halalas), so "115.0" = "115.00" and "08:15:00Z" = "11:15:00" (Saudi time) (QA-17).
      const ts = f.timestamp ? parseTimestamp(f.timestamp) : { ok: false };
      const totalH = parseAmountHalalas(f.total ?? "");
      const key = f.vat_number && f.timestamp && f.total
        ? `${f.vat_number}|${ts.ok ? ts.ms : f.timestamp}|${totalH ?? f.total}`
        : null;
      const first = seenHash.get(payloadHash) || (key ? seenKey.get(key) : undefined);
      if (first) {
        duplicateOf = first;
        res.checks.push(check("C12", STATUS.FAIL, `Same as ${first}.`));
      } else {
        seenHash.set(payloadHash, receipt.label);
        if (key) seenKey.set(key, receipt.label);
        res.checks.push(check("C12", STATUS.PASS, "Not seen before in this batch."));
      }
    }
    res.verdict = verdictOf(res.checks);
    rows.push({
      id: receipt.id,
      label: receipt.label,
      ...res,
      failed: res.checks.filter((c) => c.status === STATUS.FAIL).map((c) => c.id),
      warnings: res.checks.filter((c) => c.status === STATUS.WARNING).map((c) => c.id),
      payload_sha256: payloadHash,
      duplicate_of: duplicateOf,
    });
  }
  return rows;
}

/**
 * Describe checks for people and agents.
 *
 * :param ids: Optional list of check IDs.
 * :return: {lib_version, disclaimer, checks: [{id, ...}], verdict_rule}.
 */
export function describeChecks(ids) {
  const wanted = Array.isArray(ids) && ids.length ? ids : CHECK_IDS;
  const checks = [];
  for (const id of wanted) {
    if (Object.hasOwn(CHECK_CATALOGUE, id)) checks.push({ id, ...CHECK_CATALOGUE[id] });
  }
  return {
    lib_version: LIB_VERSION,
    disclaimer: DISCLAIMER,
    verdict_rule: "Unreadable if C01 or C02 fail; else Fail if any check fails; else Warning if any warning; else Pass. Info is never a problem.",
    checks,
  };
}

// --- SHA-256 (sync, small, so the library needs no async crypto) -------------------
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/**
 * SHA-256 of bytes or of a string's UTF-8 bytes.
 *
 * :param input: Uint8Array or string.
 * :return: Lower-case hex digest.
 */
export function sha256Hex(input) {
  const data = typeof input === "string" ? new TextEncoder().encode(input) : input;
  const bitLen = data.length * 8;
  const padded = new Uint8Array((((data.length + 9 + 63) >> 6) << 6));
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000));
  view.setUint32(padded.length - 4, bitLen >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return [...h].map((x) => x.toString(16).padStart(8, "0")).join("");
}
