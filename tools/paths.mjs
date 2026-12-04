// Shared paths and deployment targets for tools and tests.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP = fileURLToPath(new URL("../", import.meta.url));

/**
 * The spec repo (cognizant-ai-labs/agentic-web, pinned commit below), which holds the
 * reference build script, check_partner.mjs, the runtime and its linking test harness.
 * Set AGENTIC_WEB_REPO to its folder; CI checks it out at SPEC_COMMIT.
 */
export const SPEC_COMMIT = "c670081";
export const SPEC_REPO = path.resolve(process.env.AGENTIC_WEB_REPO || path.join(APP, "../agenticweb-vendor/agentic-web"));
export const SKILL = path.join(SPEC_REPO, "skills/agentify-website");

/** Where each site lives. The checker is under /qr-receipt-check/ in both. */
export const TARGETS = {
  local: { checkerOrigin: "http://127.0.0.1:8080", claimsOrigin: "http://localhost:8081" },
  production: { checkerOrigin: "https://codefixerz.github.io", claimsOrigin: "https://claim-desk-demo.github.io" },
};
export const CHECKER_PATH = "/qr-receipt-check/";
