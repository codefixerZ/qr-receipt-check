// QR Receipt Check page object: the checks shown on this page. No DOM here.
import { checkInvoiceQr, LIB_VERSION } from "./qrcheck-lib.js";

export class CheckerState {
  constructor(clock = () => Date.now()) {
    this.clock = clock;
    this.results = [];
    this.listeners = new Set();
  }

  onChange(listener) {
    this.listeners.add(listener);
  }

  /**
   * Check one or more QR texts (one per line) and show them on the page.
   *
   * :param text: One QR text, or several, one per line (batch mode).
   * :param claimed: Optional claimed amount for a single QR.
   * :param source: Where it came from, such as "pasted" or a file name.
   * :return: The results.
   */
  check(text, claimed, source = "pasted") {
    const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 50);
    const list = lines.length ? lines : [""];
    this.results = list.map((payload, i) => ({
      source: list.length > 1 ? `${source} line ${i + 1}` : source,
      payload,
      ...checkInvoiceQr(payload, { now: this.clock(), claimedTotal: list.length === 1 ? claimed : undefined }),
    }));
    for (const l of this.listeners) l(this);
    return this.results;
  }

  /** Show a decode failure (no QR in an image) as an Unreadable result. */
  showUnreadable(source, reason) {
    this.results = [{ source, payload: null, verdict: "Unreadable", checks: [{ id: "C01", status: "fail", message: reason }], fields: {}, lib_version: LIB_VERSION }];
    for (const l of this.listeners) l(this);
    return this.results;
  }

  /** get_page_results: what the page shows now, as plain data. */
  getResults() {
    return {
      lib_version: LIB_VERSION,
      count: this.results.length,
      results: JSON.parse(JSON.stringify(this.results.map(({ payload, ...rest }) => ({ ...rest, qr_base64: payload })))),
    };
  }
}

export const CheckerPage = { page: new CheckerState() };
