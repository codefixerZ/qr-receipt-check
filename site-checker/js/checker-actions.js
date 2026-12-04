// The checker's read actions, shared by the page (site-actions.js) and by the bridge
// (bridge/bridge-actions.js), so a partner site's agent gets the same answers as this
// page's agent. Pure: they read nothing from the page and change nothing.
import { checkInvoiceQr, describeChecks, CHECK_IDS } from "./qrcheck-lib.js";

export class CheckerActions {
  static checkInvoiceQr() {
    return {
      name: "check_invoice_qr",
      description: "Run the deterministic checks C01-C09 (and C11 if claimed_total is given) on one Saudi simplified e-invoice QR text (base64 TLV). Returns the verdict, every check with its status and message, the decoded fields and lib_version. The verdict comes from code: report it, never compute or change it. Changes nothing.",
      effect: "read",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["qr_base64"],
        properties: {
          qr_base64: { type: "string", minLength: 1, maxLength: 2048, description: "The QR text exactly as read from the receipt (base64)." },
          claimed_total: { type: "number", minimum: 0, maximum: 10000000, description: "Optional: the amount claimed for this receipt, in SAR, to compare with the QR total (C11)." },
        },
      },
      execute: (args) => checkInvoiceQr(args.qr_base64, { claimedTotal: args.claimed_total }),
    };
  }

  static describeChecks() {
    return {
      name: "describe_checks",
      description: "Read what check IDs C01-C12 mean, why they matter, their status if failed and their primary source. Also the verdict rule and lib_version. Changes nothing. Call it before explaining a check.",
      effect: "read",
      inputSchema: {
        type: "object", additionalProperties: false,
        properties: {
          ids: { type: "array", maxItems: 12, items: { type: "string", enum: [...CHECK_IDS] }, description: "Optional: only these check IDs." },
        },
      },
      execute: (args) => describeChecks(args.ids),
    };
  }
}
