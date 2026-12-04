// Loads the public expense policy (expense-policy.json) into the page object.
import { DeskPage } from "./desk-page.js";

export class PolicyStore {
  static URL = new URL("../expense-policy.json", import.meta.url).href;

  /**
   * Fetch the policy and hand it to the page object.
   *
   * :return: A promise of the policy, or null when it could not load (the page says so).
   */
  static async load() {
    try {
      const response = await fetch(PolicyStore.URL, { credentials: "omit" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      DeskPage.page.policy = await response.json();
      DeskPage.page._rows = null;
      return DeskPage.page.policy;
    } catch (error) {
      console.error("Expense policy did not load", error);
      return null;
    }
  }

  /** The policy for the agent, or a refusal when it is missing. */
  static get() {
    const policy = DeskPage.page.policy;
    return policy ? JSON.parse(JSON.stringify(policy)) : { ok: false, reason: "The expense policy has not loaded. Reload the page." };
  }
}
