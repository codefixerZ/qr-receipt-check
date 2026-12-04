// Registers Claim Desk's operations with the agent runtime. agent-manifest.json loads
// this module through "actions.module". Only names in "actions.agentTools" become model
// tools, called website_<name>.
//
// Spec section 3.1 says the runtime MUST show the destination and arguments before a write.
// The reference runtime runs "write" actions with no dialog (requirements AMB-1), so this
// site registers NO "write" action: every action that changes the claim is "irreversible",
// which makes the runtime ask site.js for a confirmation dialog first. A test checks it.
import { DeskPage, CATEGORIES, MAX_RECEIPTS } from "./js/desk-page.js";
import { PolicyStore } from "./js/policy-store.js";

class SiteActions {
  static registerActions(actions) {
    for (const definition of SiteActions.definitions()) actions.register(definition);
  }

  /** Every action definition, so tests can inspect them without a runtime. */
  static definitions() {
    return [
      SiteActions.listReceipts(),
      SiteActions.getReceipt(),
      SiteActions.getPolicy(),
      SiteActions.setCategory(),
      SiteActions.excludeReceipt(),
      SiteActions.finalizeClaim(),
    ];
  }

  /**
   * A receipt id. The runtime copies each definition once, when it registers it, so the
   * schema cannot list the receipts loaded later. Out-of-range ids fail the schema before
   * anything runs; an id in range with no receipt is refused by the page's own check,
   * before any dialog opens (site.js).
   */
  static idSchema(description) {
    return { type: "integer", minimum: 1, maximum: MAX_RECEIPTS, description };
  }

  /** After a confirmed change succeeds, let the page show where it happened. */
  static touching(result, what) {
    if (result?.ok) DeskPage.page.touch(what);
    return result;
  }

  static listReceipts() {
    return {
      name: "list_receipts",
      description: "Read every receipt in the visitor's claim: id, file, verdict (computed by the page's check library; never compute or change it), failed and warning check IDs, claimed and QR amounts, category, excluded flag, duplicate_of, and policy_flags (policy rule IDs worked out by the page). Also the claim version and totals. Call it before answering about the claim, and again in each turn that needs it: the visitor can change the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => DeskPage.page.getState(),
    };
  }

  static getReceipt() {
    return {
      name: "get_receipt",
      description: "Read one receipt in full: decoded QR fields, every check with its message, and qr_base64 (the QR text, which the QR checker partner can check). Changes nothing.",
      effect: "read",
      inputSchema: {
          type: "object", additionalProperties: false, required: ["id"],
          properties: { id: SiteActions.idSchema("Receipt id from website_list_receipts.") },
      },
      execute: (args) => DeskPage.page.getReceipt(args.id),
    };
  }

  static getPolicy() {
    return {
      name: "get_expense_policy",
      description: "Read the company's published expense policy (rules P1-P5 with caps). Changes nothing.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => PolicyStore.get(),
    };
  }

  static setCategory() {
    return {
      name: "set_category",
      description: "Change one receipt's expense category. Call it only when the visitor asks. The browser shows the visitor the change and asks them to confirm. Returns the new category or ok false with the page's reason.",
      effect: "irreversible",
      inputSchema: {
          type: "object", additionalProperties: false, required: ["id", "category"],
          properties: {
            id: SiteActions.idSchema("Receipt id from website_list_receipts."),
            category: { type: "string", enum: [...CATEGORIES], description: "The new category." },
          },
      },
      execute: (args) => SiteActions.touching(DeskPage.page.setCategory(args), args.id),
    };
  }

  static excludeReceipt() {
    return {
      name: "exclude_receipt",
      description: "Exclude one receipt from the claim, with the visitor's reason. Call it only when the visitor asks. The browser shows the visitor the receipt and reason and asks them to confirm. Returns ok true, or ok false with the page's reason.",
      effect: "irreversible",
      inputSchema: {
          type: "object", additionalProperties: false, required: ["id", "reason"],
          properties: {
            id: SiteActions.idSchema("Receipt id from website_list_receipts."),
            reason: { type: "string", minLength: 1, maxLength: 200, description: "The visitor's reason, in their words, such as 'personal meal'." },
          },
      },
      execute: (args) => SiteActions.touching(DeskPage.page.exclude(args), args.id),
    };
  }

  static finalizeClaim() {
    return {
      name: "finalize_claim",
      description: "Finalise the claim: lock it, give it a reference and make the CSV. It cannot be undone. Call it only when the visitor asks. In the same turn, first call website_list_receipts and wait for it: pass its version, included_count and included_claimed_total_sar. The browser shows the visitor the totals and asks them to confirm. The page refuses if the claim changed.",
      effect: "irreversible",
      inputSchema: {
        type: "object", additionalProperties: false, required: ["expected_total", "expected_count", "expected_version"],
        properties: {
          expected_total: { type: "number", minimum: 0, maximum: 10000000, description: "included_claimed_total_sar from website_list_receipts in this turn." },
          expected_count: { type: "integer", minimum: 1, maximum: 30, description: "included_count from website_list_receipts in this turn." },
          expected_version: { type: "integer", minimum: 0, description: "version from website_list_receipts in this turn." },
        },
      },
      execute: (args) => SiteActions.touching(DeskPage.page.finalize(args), "final"),
    };
  }
}

export const definitions = SiteActions.definitions;
export const registerActions = SiteActions.registerActions;
