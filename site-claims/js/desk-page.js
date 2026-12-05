// Claim Desk page object: the claim batch, its rules and its operations. No DOM here, so
// the page's own buttons (js/app.js), the agent's actions (site-actions.js), the
// confirmation dialog (site.js) and the Node tests all share one set of rules.
//
// Operations refuse by returning {ok: false, reason} and change nothing. They throw only
// on an unexpected failure, which the runtime reports to the agent as "unknown".
import { checkBatch, sha256Hex, LIB_VERSION, DISCLAIMER, parseAmountHalalas, formatHalalas, claimedToHalalas, VERDICT, parseTimestamp, revealHidden } from "./qrcheck-lib.js";

export const MAX_RECEIPTS = 30;
export const CATEGORIES = Object.freeze(["fuel", "meals", "office_supplies", "travel", "other"]);
export const FINAL_REFUSAL = "This claim is final. Start a new claim to change anything.";
export const CHANGED_REFUSAL = "The claim changed. Review it again.";

/**
 * One claim batch on this page.
 */
export class ClaimDesk {
  /**
   * :param policy: The expense policy (expense-policy.json), or null until it loads.
   * :param clock: A function returning the time in ms; tests pass a fixed one.
   */
  constructor(policy = null, clock = () => Date.now()) {
    this.policy = policy;
    this.clock = clock;
    this.receipts = [];
    this.nextId = 1;
    this.version = 0;
    this.final = null;
    this.finalizeUnknown = null;
    this.listeners = new Set();
    this.claimant = { name: "", employeeId: "" };
    // Test hook for AC-38 only: when set, finalize() throws after its checks.
    this.faultForTests = null;
    // The partner checker's public page, read from the page's own link (page fact).
    this.partnerPage = null;
    // The claim's reference date (ms) for policy ages (P3). null = today (the clock). The
    // sample pack fixes it, so its judge-path answer does not change as months pass.
    this.claimDate = null;
    this._rows = null;
  }

  /**
   * Mark what a confirmed agent action just changed (a receipt id, or "final"), so the page
   * can scroll it into view and highlight it. Display only; not part of the state.
   */
  touch(what) {
    this.touched = what;
    for (const listener of this.listeners) listener(this);
  }

  /** Subscribe to changes. The page re-renders on each. */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  _changed() {
    this.version += 1;
    this._rows = null;
    for (const listener of this.listeners) listener(this);
  }

  /** The checked rows, cached until the next change. */
  rows() {
    if (!this._rows) {
      this._rows = checkBatch(this.receipts.map((r) => ({
        id: r.id, label: `receipt ${r.id}`, payload: r.payload, readError: r.readError, claimedTotal: r.claimed,
      })), { now: this.clock() });
    }
    return this._rows;
  }

  /**
   * Add decoded receipts. Only the first MAX_RECEIPTS of a claim are kept.
   *
   * :param list: [{file, payload|null, readError?, claimed?, category?, qrBox?}].
   * :return: {ok, added, refused: [{file, reason}], message}.
   */
  addReceipts(list) {
    if (this.final) return { ok: false, reason: FINAL_REFUSAL };
    const refused = [];
    let added = 0;
    for (const item of list) {
      if (this.receipts.length >= MAX_RECEIPTS) {
        refused.push({ file: item.file, reason: `Up to ${MAX_RECEIPTS} receipts per claim` });
        continue;
      }
      const category = CATEGORIES.includes(item.category) ? item.category : "other";
      this.receipts.push({
        id: this.nextId++,
        file: String(item.file || "receipt").slice(0, 120),
        payload: typeof item.payload === "string" ? item.payload : null,
        readError: item.readError || null,
        claimed: item.claimed ?? "",
        category,
        excluded: false,
        excludeReason: "",
        // Where the QR sits in the photo (fractions), for the receipt view only. Display data.
        qrBox: item.qrBox && typeof item.qrBox === "object" ? { ...item.qrBox } : null,
      });
      added += 1;
    }
    if (added) this._changed();
    return {
      ok: added > 0 || !refused.length,
      added,
      refused,
      message: refused.length ? `Up to ${MAX_RECEIPTS} receipts per claim. ${refused.length} not added.` : `${added} added.`,
    };
  }

  /**
   * Remove every receipt and start a new claim. A finalised claim is only discarded when
   * the visitor confirmed it (the page asks first).
   *
   * :param options: {discardFinal: true} after the visitor confirmed discarding a final claim.
   * :return: {ok} or {ok: false, reason}.
   */
  reset(options = {}) {
    if (this.final && options.discardFinal !== true) {
      return { ok: false, reason: `Claim ${this.final.reference} is final. Confirm that you want to discard it and its CSV first.` };
    }
    this.claimDate = null;
    this.receipts = [];
    this.nextId = 1;
    this.final = null;
    this.finalizeUnknown = null;
    this._changed();
    return { ok: true };
  }

  /**
   * Fix the claim's reference date (used for the P3 age rule), or null for today.
   *
   * :param ms: Epoch ms, or null.
   */
  setClaimDate(ms) {
    this.claimDate = Number.isFinite(ms) ? ms : null;
    this._rows = null;
  }

  /** The date policy ages are measured on: the claim date, else now. */
  referenceTime() {
    return this.claimDate ?? this.clock();
  }

  _find(id) {
    return this.receipts.find((r) => r.id === id) || null;
  }

  /** The receipt IDs, for the actions' enum. */
  ids() {
    return this.receipts.map((r) => r.id);
  }

  /**
   * Set the claimed amount the claimant typed. Page UI only: no agent action does this.
   *
   * :return: {ok} or {ok: false, reason}.
   */
  setClaimed(id, value) {
    if (this.final) return { ok: false, reason: FINAL_REFUSAL };
    const r = this._find(id);
    if (!r) return { ok: false, reason: `There is no receipt ${id}.` };
    const text = String(value ?? "").trim();
    if (text !== "" && claimedToHalalas(text) === null) return { ok: false, reason: "Type an amount such as 46.00 (at most 2 decimals)." };
    r.claimed = text;
    this._changed();
    return { ok: true };
  }

  /** Set who claims. These stay in the page and in sly_data only. */
  setClaimant(name, employeeId) {
    this.claimant = { name: String(name || "").slice(0, 80), employeeId: String(employeeId || "").slice(0, 40) };
  }

  /** The private context for the runtime (sly_data). Never sent to a partner site. */
  slyData() {
    const out = {};
    if (this.claimant.name) out.claimant_name = this.claimant.name;
    if (this.claimant.employeeId) out.employee_id = this.claimant.employeeId;
    return out;
  }

  // --- policy -------------------------------------------------------------------

  /**
   * The policy rules a receipt breaks, worked out by code from expense-policy.json.
   *
   * :param receipt: The stored receipt.
   * :param row: Its checked row.
   * :return: [{rule, message}].
   */
  policyFlags(receipt, row) {
    const flags = [];
    const p = this.policy;
    if (!p) return flags;
    if (row.verdict === VERDICT.FAIL || row.verdict === VERDICT.UNREADABLE) {
      flags.push({ rule: "P1", message: `Verdict ${row.verdict}: ${p.rules.P1.text}` });
    }
    const cap = p.rules.P2.caps_sar?.[receipt.category];
    const total = parseAmountHalalas(row.fields.total ?? "");
    if (cap !== undefined && total !== null && total > cap * 100) {
      flags.push({ rule: "P2", message: `${formatHalalas(total)} SAR is over the ${receipt.category} cap of ${cap.toFixed(2)} SAR per receipt.` });
    }
    const ts = row.fields.timestamp ? parseTimestamp(row.fields.timestamp) : { ok: false };
    if (ts.ok && this.referenceTime() - ts.ms > p.rules.P3.max_age_days * 86400000) {
      flags.push({ rule: "P3", message: `Older than ${p.rules.P3.max_age_days} days on the claim date.` });
    }
    return flags;
  }

  // --- reads --------------------------------------------------------------------

  _summary(receipt, row) {
    return {
      id: receipt.id,
      file: receipt.file,
      verdict: row.verdict,
      failed_checks: row.failed,
      warning_checks: row.warnings,
      claimed_sar: receipt.claimed === "" ? null : receipt.claimed,
      qr_total_sar: row.fields.total,
      vat_sar: row.fields.vat,
      seller: row.fields.seller_name,
      category: receipt.category,
      excluded: receipt.excluded,
      exclude_reason: receipt.excludeReason || null,
      duplicate_of: row.duplicate_of,
      policy_flags: this.policyFlags(receipt, row),
    };
  }

  /** Totals of the included receipts. */
  totals() {
    let includedH = 0;
    let included = 0;
    let excluded = 0;
    let problemsIncluded = 0;
    const rows = this.rows();
    this.receipts.forEach((r, i) => {
      if (r.excluded) {
        excluded += 1;
        return;
      }
      included += 1;
      const h = claimedToHalalas(r.claimed);
      if (h !== null) includedH += h;
      if (rows[i].verdict === VERDICT.FAIL || rows[i].verdict === VERDICT.UNREADABLE) problemsIncluded += 1;
    });
    return { included, excluded, includedHalalas: includedH, included_total_sar: formatHalalas(includedH), problems_included: problemsIncluded };
  }

  /** list_receipts: the whole batch as plain data (copies). */
  getState() {
    const rows = this.rows();
    const t = this.totals();
    return {
      version: this.version,
      final: this.final ? { reference: this.final.reference, finalized_at: this.final.finalizedAt } : null,
      lib_version: LIB_VERSION,
      disclaimer: DISCLAIMER,
      count: this.receipts.length,
      included_count: t.included,
      excluded_count: t.excluded,
      included_claimed_total_sar: t.included_total_sar,
      partner_site: { name: "QR Receipt Check", page: this.partnerPage },
      claim_date: new Date(this.referenceTime()).toISOString().slice(0, 10),
      receipts: this.receipts.map((r, i) => this._summary(r, rows[i])),
    };
  }

  /** get_receipt: one receipt with its checks and its QR text. */
  getReceipt(id) {
    const i = this.receipts.findIndex((r) => r.id === id);
    if (i < 0) return { ok: false, reason: `There is no receipt ${id}. Read the list again.` };
    const row = this.rows()[i];
    return {
      ok: true,
      ...this._summary(this.receipts[i], row),
      fields: { ...row.fields },
      checks: row.checks.map((c) => ({ ...c })),
      qr_base64: this.receipts[i].payload,
      version: this.version,
    };
  }

  // --- changes (each has a read-only check first) ---------------------------------

  checkSetCategory(args) {
    if (this.final) return { ok: false, reason: FINAL_REFUSAL };
    const r = this._find(args.id);
    if (!r) return { ok: false, reason: `There is no receipt ${args.id}.` };
    if (!CATEGORIES.includes(args.category)) return { ok: false, reason: `Unknown category ${args.category}.` };
    if (r.category === args.category) return { ok: false, reason: `Receipt ${r.id} is already in ${args.category}.` };
    return { ok: true, receipt: r };
  }

  setCategory(args) {
    const check = this.checkSetCategory(args);
    if (!check.ok) return check;
    const from = check.receipt.category;
    check.receipt.category = args.category;
    this._changed();
    return { ok: true, id: args.id, from, to: args.category, version: this.version };
  }

  checkExclude(args) {
    if (this.final) return { ok: false, reason: FINAL_REFUSAL };
    const r = this._find(args.id);
    if (!r) return { ok: false, reason: `There is no receipt ${args.id}.` };
    if (r.excluded) return { ok: false, reason: `Receipt ${r.id} is already excluded.` };
    const reason = String(args.reason ?? "").trim();
    if (!reason) return { ok: false, reason: "Give a short reason for excluding it." };
    if (reason.length > 200) return { ok: false, reason: "Keep the reason under 200 characters." };
    return { ok: true, receipt: r, reason };
  }

  exclude(args) {
    const check = this.checkExclude(args);
    if (!check.ok) return check;
    check.receipt.excluded = true;
    check.receipt.excludeReason = check.reason;
    this._changed();
    return { ok: true, id: args.id, excluded: true, reason: check.reason, version: this.version };
  }

  /** Page UI only: put an excluded receipt back. */
  include(id) {
    if (this.final) return { ok: false, reason: FINAL_REFUSAL };
    const r = this._find(id);
    if (!r || !r.excluded) return { ok: false, reason: `Receipt ${id} is not excluded.` };
    r.excluded = false;
    r.excludeReason = "";
    this._changed();
    return { ok: true };
  }

  /**
   * The read-only check before finalising, and what the dialog shows.
   *
   * :param args: {expected_total, expected_count, expected_version}.
   * :return: {ok: true, summary} or {ok: false, reason}.
   */
  checkFinalize(args) {
    if (this.final) return { ok: false, reason: FINAL_REFUSAL };
    if (this.finalizeUnknown) return { ok: false, reason: "The last attempt to finalise has an unknown outcome. Reload the page and check before you try again." };
    if (!this.receipts.length) return { ok: false, reason: "There are no receipts in this claim." };
    if (args.expected_version !== this.version) return { ok: false, reason: CHANGED_REFUSAL };
    const t = this.totals();
    if (!t.included) return { ok: false, reason: "Every receipt is excluded; there is nothing to claim." };
    const missing = this.receipts.filter((r) => !r.excluded && claimedToHalalas(r.claimed) === null).map((r) => r.id);
    if (missing.length) return { ok: false, reason: `Enter a claimed amount for receipt ${missing.join(", ")} first.` };
    if (args.expected_count !== t.included) return { ok: false, reason: `${CHANGED_REFUSAL} (${t.included} receipts are included, not ${args.expected_count}.)` };
    const expectedH = claimedToHalalas(args.expected_total);
    if (expectedH !== t.includedHalalas) return { ok: false, reason: `${CHANGED_REFUSAL} (The included total is ${t.included_total_sar} SAR.)` };
    const rows = this.rows();
    const failing = this.receipts.filter((r, i) => !r.excluded && (rows[i].verdict === VERDICT.FAIL || rows[i].verdict === VERDICT.UNREADABLE)).map((r) => r.id);
    return {
      ok: true,
      summary: {
        "Receipts included": String(t.included),
        "Included total": `${t.included_total_sar} SAR`,
        "Receipts excluded": String(t.excluded),
        "Failed or unreadable receipts still included": failing.length ? `Warning: receipt ${failing.join(", ")}` : "None",
        "Check library": `qrcheck-lib v${LIB_VERSION}`,
      },
    };
  }

  /** The finalise arguments for the current state, for the page's own button. */
  finalizeArgs() {
    const t = this.totals();
    return { expected_total: t.includedHalalas / 100, expected_count: t.included, expected_version: this.version };
  }

  /**
   * Lock the batch, give it a reference and build the CSV. Irreversible.
   *
   * :return: {ok: true, reference, receipt_count, included_total_sar, csv_sha256} or a refusal.
   */
  finalize(args) {
    const check = this.checkFinalize(args);
    if (!check.ok) return check;
    try {
      if (this.faultForTests) throw new Error(this.faultForTests);
      const finalizedAt = new Date(this.clock()).toISOString();
      const day = finalizedAt.slice(0, 10).replace(/-/g, "");
      // The reference comes from a hash of the rows with an empty ref column, then the
      // rows are built again with the reference in column 1 only (no text replacement, so
      // seller names, file names and reasons are never touched).
      const reference = `CLM-${day}-${sha256Hex(this._csvRows("")).slice(0, 4).toUpperCase()}`;
      const rowsText = this._csvRows(reference);
      const rowsSha = sha256Hex(rowsText);
      const csv = `${rowsText}# Checks by qrcheck-lib v${LIB_VERSION}. ${DISCLAIMER}\n# Reference date is the UTC date of finalising (${finalizedAt.slice(0, 10)}).\n# SHA-256 of the rows above: ${rowsSha}\n`;
      this.final = { reference, finalizedAt, csv, rowsSha256: rowsSha, totals: this.totals() };
    } catch (error) {
      this.finalizeUnknown = String(error.message || error);
      for (const listener of this.listeners) listener(this);
      throw error;
    }
    this._changed();
    return {
      ok: true,
      reference: this.final.reference,
      receipt_count: this.final.totals.included,
      included_total_sar: this.final.totals.included_total_sar,
      rows_sha256: this.final.rowsSha256,
      note: "The claim is locked. The visitor can download the CSV or print the summary on the page.",
    };
  }

  /** CSV of every receipt, with a header line. */
  _csvRows(reference) {
    const header = ["ref", "receipt", "file", "seller", "vat_number", "timestamp", "qr_total_sar", "vat_sar", "claimed_sar", "verdict", "failed_checks", "category", "excluded", "exclude_reason"];
    const rows = this.rows();
    const lines = [header.join(",")];
    this.receipts.forEach((r, i) => {
      const row = rows[i];
      lines.push([
        reference, r.id, revealHidden(r.file), revealHidden(row.fields.seller_name ?? ""), row.fields.vat_number ?? "", row.fields.timestamp ?? "",
        row.fields.total ?? "", row.fields.vat ?? "", r.claimed, row.verdict, row.failed.join(" "), r.category,
        r.excluded ? "yes" : "no", revealHidden(r.excludeReason),
      ].map(csvCell).join(","));
    });
    return `${lines.join("\n")}\n`;
  }
}

/**
 * Quote one CSV cell. A cell that a spreadsheet would read as a formula gets a leading
 * apostrophe, because seller names come from untrusted QR codes.
 */
export function csvCell(value) {
  let s = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The one page object, shared by the page script, the actions and site.js. */
export const DeskPage = { page: new ClaimDesk() };
