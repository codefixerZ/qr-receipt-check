// Free-model fallback and readable provider errors, in site code. The pinned runtime is not
// edited: its LlmClient (runtime/llm.js) builds the request body itself and has no way to
// send OpenRouter's `models` fallback list, so this wraps LlmClient.prototype.chat instead.
// Source: agenticweb-app/shared/model-fallback.js.
//
// What it does:
//  - On openrouter.ai with a `:free` model, when the provider answers "busy" (HTTP 429
//    "temporarily rate-limited upstream", shared by everyone) or "no endpoint", it waits a
//    moment and asks the next free model: at most MAX_ATTEMPTS requests per model step.
//    It never falls back on the visitor's own limits (per day, per minute), a refused key,
//    or a paid model, and never on any other provider.
//  - Every attempt is the runtime's own model call, so the trace has one LLM row per
//    attempt with the model asked and (on success) the model that answered (respModel).
//    A "model_fallback" note records each switch and why.
//  - An HTTP error from any provider reaches the chat and the relay as one short sentence.
//    The raw provider body stays in the trace (View raw trace) and on error.raw.

/** The router host this fallback applies to. */
export const OPENROUTER_HOST = "openrouter.ai";

/**
 * Free models tried in order when the one asked for is busy. Chosen from OpenRouter's public
 * model list (2026-12-06): all three take `tools` and `tool_choice`, and each is served by a
 * different upstream provider (Google AI Studio, NVIDIA, Baidu), so one busy provider does
 * not take out the fallback too. gemma-4-31b stays first: it is the runtime's own
 * "Connect with OpenRouter" model and this site's network model.
 */
export const FREE_MODEL_CHAIN = Object.freeze([
  "google/gemma-4-31b-it:free",
  "nvidia/nemotron-3-ultra-550b-a55b:free",
  "baidu/ernie-5.5-flash-preview:free",
]);

/** Requests per model step, the first one included. */
export const MAX_ATTEMPTS = 3;
/** Wait before the 2nd and the 3rd attempt. */
export const BACKOFF_MS = Object.freeze([1200, 2400]);
/** After a fallback answers, later steps start with it for this long, then the first model again. */
export const STICKY_MS = 5 * 60 * 1000;
/** The trace note kind for one switch to the next model. */
export const FALLBACK_NOTE = "model_fallback";

const HTTP_RE = /^LLM HTTP (\d{3}):\s*([\s\S]*)$/;

/** The model name without the vendor, for short labels: "gemma-4-31b-it:free". */
export function shortModel(model) {
  const s = String(model || "");
  return s.includes("/") ? s.slice(s.indexOf("/") + 1) : s;
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

function clip(text, n) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

/**
 * What kind of limit or failure a provider error text names. Works on the runtime's raw
 * "LLM HTTP 429: {json…}" text (often cut at 300 characters) and on this file's own
 * sentences, so the chat hint can tell them apart too.
 *
 * :return: "daily" | "minute" | "busy" | "rate" | "auth" | "credits" | "unavailable" | "other".
 */
export function errorKind(text, status = 0) {
  const t = String(text || "");
  const code = Number(status) || Number(/\bHTTP (\d{3})\b/.exec(t)?.[1]) || 0;
  // The status decides first for refusals of the key itself, whatever the text says, so a
  // 401/402/403 never counts as "busy" and never triggers a fallback request.
  if (code === 401 || code === 403) return "auth";
  if (code === 402) return "credits";
  if (/free-models-per-day|per[ -]?day\b|daily limit|today's free requests/i.test(t)) return "daily";
  if (/free-models-per-min|per[ -]?min(ute)?\b|tokens per minute|\b[TR]PM\b|this minute/i.test(t)) return "minute";
  if (/rate-limited upstream|temporarily rate-limited|busy at its provider|overloaded/i.test(t)) return "busy";
  if ([429, 502, 503].includes(code) && /Provider returned error/i.test(t)) return "busy";
  if (code === 429 || /rate.?limit|too many requests|quota/i.test(t)) return "rate";
  if (code === 401 || code === 403) return "auth";
  if (code === 402) return "credits";
  if (code === 404 || /no endpoints found|not a valid model/i.test(t)) return "unavailable";
  if (code === 502 || code === 503) return "busy";
  return "other";
}

/**
 * Read a runtime provider error ("LLM HTTP <status>: <body>").
 *
 * :param error: The error the runtime threw, or its message.
 * :return: {status, kind, provider, detail, raw} or null when it is not an HTTP error from
 *   the provider (no key, network, abort, a site's own refusal).
 */
export function parseProviderError(error) {
  const raw = String(error?.raw || error?.message || error || "");
  const m = HTTP_RE.exec(raw);
  if (!m) return null;
  const status = Number(m[1]);
  const body = m[2] || "";
  let json = null;
  try { json = JSON.parse(body); } catch { /* the runtime cuts the body at 300 characters */ }
  const err = json?.error || {};
  const provider = String(err.metadata?.provider_name || (/"provider_name"\s*:\s*"([^"]{1,60})"/.exec(body) || [])[1] || "");
  const upstream = String(err.metadata?.raw || (/"raw"\s*:\s*"([^"]{1,200})/.exec(body) || [])[1] || "");
  const message = String(err.message || (/"message"\s*:\s*"([^"]{1,200})/.exec(body) || [])[1] || (json ? "" : body));
  const kind = errorKind(`${message} ${upstream}`, status);
  const detail = clip(upstream && kind !== "busy" ? upstream : message, 110);
  return { status, kind, provider, detail, raw };
}

/**
 * One short sentence for the chat and the relay.
 *
 * :param info: parseProviderError's result.
 * :param attempts: [{model, status, kind}] tried in this step (optional).
 */
export function friendlyText(info, attempts = []) {
  const tried = attempts.length > 1 ? ` Tried ${attempts.length} free models (${attempts.map((a) => shortModel(a.model)).join(", ")}); none could answer.` : "";
  switch (info.kind) {
    case "busy":
      return info.status === 429
        ? `The free model is busy at its provider${info.provider ? ` (${info.provider})` : ""}: HTTP 429, a limit shared by everyone, not your daily quota.${tried}`
        : `The free model's provider${info.provider ? ` (${info.provider})` : ""} is down or overloaded (HTTP ${info.status}).${tried}`;
    case "daily":
      return `Your OpenRouter key has used today's free requests (HTTP ${info.status}, daily limit for free models).`;
    case "minute":
      return `Too many requests this minute for this key (HTTP ${info.status}).`;
    case "rate":
      return `The AI provider is limiting requests (HTTP ${info.status}).`;
    case "auth":
      return `The AI provider refused the key (HTTP ${info.status}). Check it in AI model settings.`;
    case "credits":
      return `The AI provider asks for credits for this model (HTTP ${info.status}).`;
    case "unavailable":
      return `The model is not available at the provider right now (HTTP ${info.status}).${tried}`;
    default:
      return `The AI provider returned an error (HTTP ${info.status}${info.detail ? `: ${info.detail}` : ""}).`;
  }
}

/** The advice under a provider error in the chat, by kind. */
export function adviceText(kind) {
  const rest = " The checks on this page keep working without AI.";
  switch (kind) {
    case "busy":
      return `The free model's provider is busy for everyone right now; your daily allowance is not used up. Wait a minute and ask again, or use the demo.${rest}`;
    case "daily":
      return `Free models allow about 50 requests a day per OpenRouter account; the count resets at 00:00 UTC. Use the demo, or another key in AI model settings.${rest}`;
    case "minute":
      return `Free models allow only a few requests a minute. Wait a minute and ask again, or use the demo.${rest}`;
    default:
      return `Free models allow about 50 requests a day (OpenRouter free tier) and a few per minute. Try again later, or use another key in AI model settings.${rest}`;
  }
}

/** An Error with the short sentence as its message; the raw text stays on .raw. */
export function friendlyError(info, attempts, cause) {
  const error = new Error(friendlyText(info, attempts));
  error.name = "ProviderHttpError";
  error.status = info.status;
  error.kind = info.kind;
  error.provider = info.provider;
  error.raw = info.raw;
  error.attempts = attempts;
  error.cause = cause;
  return error;
}

/**
 * The models one step asks, in order.
 *
 * :param baseUrl: The router's base URL.
 * :param model: The model the runtime asked for.
 * :param options: {mock, chain, hosts, preferred}.
 * :return: [model, …] with at most MAX_ATTEMPTS entries; just [model] when no fallback applies.
 */
export function modelPlan(baseUrl, model, { mock = false, chain = FREE_MODEL_CHAIN, hosts = [OPENROUTER_HOST], preferred = "" } = {}) {
  const asked = String(model || "");
  if (mock || !hosts.includes(hostOf(baseUrl)) || !/:free$/.test(asked)) return [asked];
  const plan = [...new Set([asked, ...chain])].slice(0, MAX_ATTEMPTS);
  if (preferred && plan.includes(preferred) && preferred !== plan[0]) {
    plan.splice(plan.indexOf(preferred), 1);
    plan.unshift(preferred);
  }
  return plan;
}

function wait(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    const handle = setTimeout(() => {
      signal?.removeEventListener?.("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(handle);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener?.("abort", stop, { once: true });
  });
}

/**
 * Wrap LlmClient.prototype.chat with the fallback and the readable errors. Safe to call twice.
 *
 * :param LlmClient: The runtime's class (runtime/llm.js), the same module the engine uses.
 * :param options: {chain, hosts, backoffMs, stickyMs, now(), sleep(ms, signal), onAnswer(info)}.
 * :return: {uninstall(), state} where state.lastAnswer = {asked, answered, fellBack, attempts}.
 */
export function installModelFallback(LlmClient, options = {}) {
  const proto = LlmClient?.prototype;
  if (!proto || typeof proto.chat !== "function") return { uninstall() {}, state: {} };
  if (proto.chat.__modelFallback) return proto.chat.__modelFallback;
  const cfg = {
    chain: FREE_MODEL_CHAIN, hosts: [OPENROUTER_HOST], backoffMs: BACKOFF_MS, stickyMs: STICKY_MS,
    now: () => Date.now(), sleep: wait, ...options,
  };
  const original = proto.chat;
  const state = { preferred: "", until: 0, lastAnswer: null };

  async function chat(args = {}) {
    const asked = String(args.model || "");
    const preferred = state.preferred && cfg.now() < state.until ? state.preferred : "";
    const plan = modelPlan(this.baseUrl, asked, { mock: this.mock, chain: cfg.chain, hosts: cfg.hosts, preferred });
    const attempts = [];
    for (let i = 0; i < plan.length; i += 1) {
      const model = plan[i];
      if (i > 0) await cfg.sleep(cfg.backoffMs[i - 1] ?? cfg.backoffMs.at(-1) ?? 0, args.signal);
      try {
        const result = await original.call(this, { ...args, model });
        attempts.push({ model, status: 200, kind: "ok" });
        if (model !== asked) {
          state.preferred = model;
          state.until = cfg.now() + cfg.stickyMs;
        } else if (state.preferred && model === state.preferred) {
          state.until = cfg.now() + cfg.stickyMs;
        }
        state.lastAnswer = { asked, answered: result?.model || model, requested: model, fellBack: model !== asked, attempts };
        cfg.onAnswer?.(state.lastAnswer);
        return result;
      } catch (error) {
        if (error?.name === "AbortError" || args.signal?.aborted) throw error;
        const info = parseProviderError(error);
        if (!info) throw error;
        attempts.push({ model, status: info.status, kind: info.kind });
        if (model === state.preferred) state.until = 0;
        const next = plan[i + 1];
        const switchable = info.kind === "busy" || info.kind === "unavailable";
        if (!next || !switchable) throw friendlyError(info, attempts, error);
        this.trace?.note(FALLBACK_NOTE, {
          parent: args.parentSpan ?? null, origin: args.origin, from: model, to: next,
          httpStatus: info.status, reason: info.kind, provider: info.provider,
        });
      }
    }
    throw new Error("No model to ask.");
  }

  const handle = {
    state,
    uninstall() {
      if (proto.chat === chat) proto.chat = original;
    },
  };
  chat.__modelFallback = handle;
  proto.chat = chat;
  return handle;
}
