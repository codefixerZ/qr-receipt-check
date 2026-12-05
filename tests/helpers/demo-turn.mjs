// One assistant turn on Claim Desk with no key: the real runtime on the manifest's scripted
// default router (shared/demo-model.js), the real checker files and bridge (ExampleWeb stub).
import path from "node:path";
import { setUp, APP, CHECKER, CLAIMS } from "./two-sites.mjs";

const { Engine } = await import(path.join(APP, "site-claims/runtime/engine.js"));
const siteActions = await import(path.join(APP, "site-claims/site-actions.js"));
const { installDemoRouter, DEMO_MODEL_PATH } = await import(path.join(APP, "shared/demo-model.js"));
export const DEMO = `${CLAIMS}/${DEMO_MODEL_PATH}`;
export const SLY = { claimant_name: "Test Person", employee_id: "E-0001" };

/**
 * :param message: The visitor's question ("" boots only).
 * :param options: {consent: "allow"|"always"|"decline", confirm: bool, byokKey,
 *   onConsentAsked(info), onConsentDecided(info, decision), onReview(items), onReviewed(ok), onTrace(event),
 *   more: [{message, before(engine)}] further turns on the same engine}.
 * :return: {setup, result, error, cards, calls, engine, trace}.
 */
export async function demoTurn(message, options = {}) {
  const { consent = "allow", confirm = false, byokKey = "" } = options;
  const setup = await setUp(() => ({ text: "the external router must not be called" }));
  const calls = [];
  const cards = [];
  const savedLocation = globalThis.location;
  globalThis.location = new URL(`${CLAIMS}/`);
  setup.web.install();
  const remove = installDemoRouter(DEMO, { onCall: (c) => calls.push(c) });
  let engine;
  let result = null;
  const results = [];
  let error = null;
  try {
    engine = new Engine({ originUrl: CLAIMS, byokKey });
    if (options.onTrace) engine.trace.addEventListener("event", (e) => options.onTrace(e.detail));
    engine.onConsent = async (info) => {
      cards.push({ ...info, checkerRequestsBefore: setup.web.requestsTo(CHECKER, null).length });
      options.onConsentAsked?.(info);
      options.onConsentDecided?.(info, consent);
      return consent;
    };
    engine.onActionConfirm = async (items) => {
      options.onReview?.(items);
      options.onReviewed?.(confirm);
      return confirm;
    };
    await engine.loadTop();
    const scope = { base: engine.top.base, network: engine.top.network.name };
    for (const def of siteActions.definitions()) engine.actions.register(scope, def);
    if (message) result = await engine.runTurn(message, { slyData: SLY });
    // Later turns on the same engine (so a standing "Always allow" carries over).
    for (const next of options.more || []) {
      await next.before?.(engine);
      results.push(await engine.runTurn(next.message, { slyData: SLY }));
    }
  } catch (err) {
    error = err;
  } finally {
    remove();
    setup.web.restore();
    if (savedLocation === undefined) delete globalThis.location;
    else globalThis.location = savedLocation;
  }
  return { setup, result, results, error, cards, calls, engine, trace: engine?.trace.events || [] };
}
