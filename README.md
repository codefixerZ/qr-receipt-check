# QR Receipt Check + Claim Desk

Two open agentic websites (Worldwide Agentic Web MVP spec, profile 0.2/0.3) for Saudi
simplified e-invoice receipts.

- **QR Receipt Check** (`site-checker/`): paste a receipt's QR text or drop a photo. The
  page decodes the seller, VAT number, time, total and VAT, and runs checks C01-C09 in your
  browser. Its agent network `ksa_invoice_qr_check` shares two pure reads
  (`check_invoice_qr`, `describe_checks`) with every site.
- **Claim Desk** (`site-claims/`): review an expense claim of up to 30 receipt photos with
  no AI. A two-agent network (`claim_desk_assistant` + `policy_reviewer`) can consult QR
  Receipt Check after you agree at a consent gate. You confirm every change in a dialog.
  Finalising gives a CSV with a SHA-256 of its rows. The **Agent relay** panel draws each
  question as two lanes, one per website, with the consent gate between them and a list of
  what crosses to the other site and what stays in this tab. It is drawn from the runtime's
  own trace, not from a script.

Format and consistency checks only. Not a ZATCA validation and not tax advice. All data in
the samples is fictional.

**Demo · no key (the default).** With no key, Claim Desk runs on a *scripted demo model*
in your tab: the answers are worded in advance, and every place that shows the model says
so ("Demo · scripted model, no key"). The rest is real: the runtime, the consent gate, the
fetch of QR Receipt Check's published agent from its own origin, its `check_invoice_qr` in
that site's bridge frame, and every check result quoted. The script only answers the five
tour questions; for anything else it points you to your own model.

**My model.** The site never pays for AI. You choose the model. Free options:
- **Connect with OpenRouter** (free model `google/gemma-4-31b-it:free`, no card, about 50 requests a day). Free models are often busy at their provider (HTTP 429 "temporarily rate-limited upstream", a limit shared by everyone). Then the page waits a moment and asks the next free model, `nvidia/nemotron-3-ultra-550b-a55b:free`, then `baidu/ernie-5.5-flash-preview:free`: at most 3 requests per model step, never for your own daily or per-minute limit, a paid model or another provider. The relay's model line names the model that actually answered.
- A Google AI Studio free-tier key.
- A Groq free-tier key. Groq's 8K tokens/minute limit is below one QR-checker question (about 10K tokens across 4 calls), so expect a rate-limit message on that step.
- No AI at all: every check, the receipt list, exclusions, finalising and the CSV work without a model.

## Live sites and network URLs

| Site | Page | Network URL (what other agent sites call) |
| --- | --- | --- |
| QR Receipt Check | https://codefixerz.github.io/qr-receipt-check/ | `https://codefixerz.github.io/qr-receipt-check/ksa_invoice_qr_check` |
| Claim Desk | https://claim-desk-demo.github.io/ | `https://claim-desk-demo.github.io/claim_desk` |

Source and tests: https://github.com/codefixerZ/qr-receipt-check and
https://github.com/claim-desk-demo/claim-desk-demo.github.io (the same source; each repo's
workflow deploys its own site).

## Judge path: 60 seconds, no key

Open **Claim Desk** (https://claim-desk-demo.github.io/). Nothing to sign in to.

| t | You do | You see |
| --- | --- | --- |
| 0-5 s | land | A headline naming both sites in their colours (blue = Claim Desk, green = QR Receipt Check, amber = you). The six fictional sample receipts are already in, checked **by code** (2 Fail, 1 Warning, 1 Unreadable), receipt 3 open with numbered notes |
| 5-25 s | click **▶ Play the 60-second demo**; it asks "Ask the QR checker what warning C08 on receipt 3 means."; click **Allow once** at the amber gate | The relay shows what crosses (receipt 3's QR text and the question, with the byte count) and what stays (your name and ID, any key, the other 5 receipts). Nothing reaches the other site before your click. The other site's agent loads by URL into the green lane and runs `check_invoice_qr`; the answer cites C08; receipt 3 gets note 2 from QR Receipt Check's agent |
| 25-45 s | chips **What can't go in?**, then **Remove what can't go in** (confirm two dialogs) | The policy agent lists the problems; the assistant proposes excluding receipt 4 (duplicate of 2) and receipt 6 (no readable QR), each in the page's own dialog, with the receipt shown in the middle; it tells you receipt 2's claimed amount is wrong (64.00 vs QR 46.00): type 46.00 in the receipt view and C11 turns Pass |
| 45-60 s | **Exclude receipt 5** (confirm), then **Finalise** (confirm) | Stamp `CLM-…`, 0 problems if you fixed receipt 2 (else an amber "finalised with 1 flagged receipt" line), Download CSV |

Also try: **Decline** at the gate (the green lane stays "Not contacted" and the other site
receives nothing); **Use my own receipts** (clears the samples; add photos);
**View raw trace** (the runtime's own Developer trace); `/conformance.html` → **Run
self-test**; QR Receipt Check → **Check an example**.

**With your own model.** Click **My model** → **Connect with OpenRouter (free model)** (or
paste a free Google AI Studio / Groq key) → **Save and start**. The page reloads (the sample
pack reloads too). Ask anything; the same relay and gate apply. **Demo · no key** switches
this tab back to the script without deleting your saved setup.

Why the manifest says `"mock": true`: spec §4 allows a default router that works without a
visitor key, and the runtime labels a mock router as such. The agentify-website template
advises `mock: false` for a real site; this is a deliberate, labelled deviation from the
template so judges can see two sites' agents cooperate with no key. With a key, the runtime
uses `byok_router` (OpenRouter) and never calls the script. See the conformance page row
"§4 Default inference".

## Run and test locally (Node 22)

The build and some tests use the spec repo, `cognizant-ai-labs/agentic-web`, at commit
`c670081c4b15610d68901e3ff648e5ae03ad7e6f`. Put it next to this folder as
`../agenticweb-vendor/agentic-web`, or point `AGENTIC_WEB_REPO` at it.

```shell
git clone https://github.com/cognizant-ai-labs/agentic-web ../agenticweb-vendor/agentic-web
git -C ../agenticweb-vendor/agentic-web checkout c670081c4b15610d68901e3ff648e5ae03ad7e6f
(cd tools && npm ci --ignore-scripts)        # dev-only: jsqr, qrcode, pngjs, jpeg-js
node tools/sync-lib.mjs                      # copy shared/ into both sites
node tools/configure.mjs --target local      # point Claim Desk at the local checker; build + --check
node --test "tests/*.test.mjs"               # unit, runtime (scripted model), conformance, decode
node tools/serve-static.mjs site-checker --port 8080 --base /qr-receipt-check/ &
node tools/serve-static.mjs site-claims --port 8081 &
node tools/cross-origin-check.mjs            # check_partner.mjs both ways + headers
```

Then open http://localhost:8081/ (Claim Desk) and http://127.0.0.1:8080/qr-receipt-check/
(QR Receipt Check). The two host names keep the runtime's local key cookie apart.

With no key, Claim Desk runs on the scripted demo model in the page (no extra server).
`tools/mock-router.mjs` is an older dev-only scripted router on http://127.0.0.1:8791/v1 for
testing the BYOK path with a fake key (add it to the CSP `connect-src` locally only).

## Release (GitHub Pages via Actions)

The committed sources may be in either configuration. `.github/workflows/pages.yml` always:
1. checks out the pinned spec repo;
2. runs `node tools/sync-lib.mjs --check`;
3. runs `node tools/configure.mjs --target production`, which points Claim Desk at the hosted checker and rebuilds both networks with `--check`;
4. runs `node tools/release-check.mjs --target production`, which fails on any loopback or plain-HTTP address in a published file, a wrong partner URL, `allowed_peers` or CSP, or a modified runtime;
5. runs all tests;
6. uploads the site folder.

A local configuration cannot reach Pages. After both sites are deployed, run
`node tools/cross-origin-check.mjs --target production`.

`build_network.mjs --check` prints one expected warning for Claim Desk:
"partner_rules differs from templates/network.hocon". Our partner rules are rewritten for
expense claims. The template's text is about bookings, dates and numbers of people.

## Call this checker from your agentic site

On your agent, add the network URL above to `tools` and add a `link_labels` entry
(`"<url>": "QR Receipt Check"`). Put `https://codefixerz.github.io` in your manifest's
`allowed_peers`, and in your CSP `connect-src` and `frame-src`. Your visitors pay for their
own model calls. Never put a visitor's name or ID in a request: the card shows the request
before anything is sent.

## Files

| Path | What |
| --- | --- |
| `shared/qrcheck-lib.js` | The check library (source of truth, copied byte for byte into both sites; version in every footer) |
| `shared/qr-decode.js`, `site-*/vendor/jsQR.js` | In-browser QR decode (jsQR 1.4.0) |
| `site-*/agent-manifest.json`, `*.network.json`, `links.json` | Public agent files. `*.hocon` is the source; the build writes the JSON |
| `site-*/runtime/` | Reference runtime from the spec repo, unchanged |
| `site-*/site.js`, `site-actions.js`, `js/assistant-mount.js` | Mounting, site actions, confirmation dialogs; only a real click (`event.isTrusted`) answers the consent card or confirms a dialog |
| `shared/demo-model.js` | Demo · no key: the scripted model, answering in the page at the manifest's default router |
| `shared/model-fallback.js` | Free-model fallback on openrouter.ai (wraps the runtime's `LlmClient.chat` from site code; no runtime edit) and one short sentence for any provider HTTP error; the raw answer stays in the trace |
| `site-claims/js/relay-model.js`, `agent-relay.js` | The Agent relay: steps from the runtime trace (`relay-model.js`, no DOM) and the panel |
| `site-claims/js/receipt-focus.js`, `demo-player.js`, `model-mode.js` | Receipt view with numbered notes; the Play driver; the Demo / My model switch |
| `site-checker/bridge/bridge-actions.js` | The two reads shared with other sites |
| `site-*/conformance.html` | Spec clause → file → evidence, plus a no-key self-test |
| `tests/` | `qrcheck-lib`, `qr-decode`, `desk`, `two-sites` (the real runtime with a scripted model), `demo-mode`, `relay` (the relay from a real trace; pinned runtime fields, classes and storage slots), `realmodel` (free-model fallback and provider errors on the real runtime with a stub router; failed-turn states) and `conformance` tests |
| `tools/` | sync, configure, release check, static server, cross-origin check, fixture images, mock router |

## Known limits

- The checks read only the QR. Nothing is sent to ZATCA or verified against it. Phase 2 signatures are not checked (ZATCA's documents disagree on what tag 6 holds and what tag 7 signs). Duplicates are detected within one claim only.
- The fixtures are synthetic. Real thermal receipts photographed by phone are untested. The QR must be at least about 200 px wide in the photo; otherwise paste the QR text.
- Receipts and the finalised claim live only in the open tab. Reloading the page discards them. **Save and start** in AI settings and the Demo / My model switch reload the page; only the sample pack is reloaded after that.
- The demo script answers only the five tour questions.
- Light theme only, by design: one checked palette (every page declares `color-scheme: light`).
- The relay's gate and the runtime's consent card both offer Allow/Decline (the relay forwards to the card), so a screen reader meets two sets of consent buttons.
- Runtime (unchanged reference copy) limits, and what this site does about them:
  - Provider errors are shown as raw JSON (upstream issue #130). We turn any provider HTTP error into one short sentence (the raw answer stays in **View raw trace**), and the advice under it names the cause: the free model busy for everyone (wait a minute), or your own daily or per-minute limit. **Use the demo** is one click away.
  - The runtime builds the model request itself, so it cannot send OpenRouter's `models` fallback list. The free-model fallback retries in the page instead (each attempt is its own LLM row in the trace). It covers the runtime's default runner only, not `?runner=langchain`.
  - The runtime's agents box says "Done" after every turn, also a failed one. After a failed turn we show "Stopped: the turn failed" and mark this site's agent failed, and the tour's next step stays on the failed question.
  - The runtime's chat and settings fields have weak labels and misleading placeholders (#135). We add `aria-label`s and clearer placeholders, and list Connect with OpenRouter first.
  - The runtime's busy text says "Planning your trip…" (from its template). We replace it with "Working on your question…".
  - With no consent hook, a bare runtime Engine allows every peer (headless default). The page's Play driver refuses to run unless the runtime's own consent card is in place and wrapped by this page.
  - When an agent uses up its steps, the runtime returns an empty answer. We show "I stopped at my step limit…" instead.
  - The runtime sets no timeout on a partner's files. We limit fetches to other sites to 30 s, so a partner that never answers fails the call instead of hanging the chat. A partner that sends headers and then stalls its body is not covered.
  - The consent card shows only the first 140 characters of a request. **Always allow** covers that host until you reload. The relay still draws every later crossing, as "Allowed earlier (Always allow, until reload)" with what crossed and what stayed, and its **Revoke** link takes the permission back (the next hand-off asks again).
  - Every agent is offered every website tool, so `policy_reviewer` is offered the three changing actions too. Its instructions say reads only. The confirmation dialog stays the hard stop for any change.
  - On `localhost`/`127.0.0.1` only, the runtime copies the saved key into a cookie for that host. Use a fake or low-limit key for local tests.
- QR Receipt Check runs on `codefixerz.github.io`, an origin shared with any other GitHub Pages site of that account. A key saved in its chat is readable by those sites, so that account hosts no other Pages sites.

## Licence

Our code: MIT (`LICENSE`). Vendored works: the agent runtime and jsQR (Apache-2.0). See
`THIRD-PARTY-NOTICES.md`.
