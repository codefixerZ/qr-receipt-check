# Writes conformance.html for both sites from one table (requirements section 7).
import html, os
APP = os.path.join(os.path.dirname(__file__), "..")
CSP_CHECKER = open(os.path.join(APP, "site-checker/index.html")).read().split('content="',2)[1].split('"',1)[0] if False else None

def page(site, title, network, rows, csp, extra=""):
    badges = (f'<p class="badges"><span class="badge">{len(rows)} spec rows mapped</span><span class="badge">Runtime: pinned copy, byte-identical (release check)</span>'
              f'<span class="badge" id="selftest-badge">Self-test: 4 cases, run it below</span></p>')
    trs = "\n".join(f"<tr><td>{html.escape(c)}</td><td>{html.escape(r)}</td><td>{h}</td><td>{e}</td></tr>" for c, r, h, e in rows)
    return f"""<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="{csp}">
  <title>{title} · Conformance</title>
  <meta name="color-scheme" content="light">
  <link rel="icon" href="favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="css/site.css">
  <script type="module" src="js/conformance.js"></script>
</head>
<body{' class="checker"' if site == 'site-checker' else ''}>
  <a class="skip" href="#main">Skip to content</a>
  <header class="site"><a class="name" href="./">{title}</a><nav aria-label="Main"><a href="./">Home</a><a href="#selftest">Self-test</a></nav></header>
  <main id="main">
    <h1>Open Agentic Web conformance</h1>
    {badges}
    <p class="lede">Source code and tests: <a href="{REPOS[site]}">{REPOS[site]}</a>. How this site meets the Worldwide Agentic Web MVP spec (Profile 0.2/0.3, cognizant-ai-labs/agentic-web @ c670081). Each row links to the file or the evidence. Network: <a class="mono" href="{network}.network.json">{network}</a>.</p>
    <section class="card" aria-labelledby="table-h">
      <h2 id="table-h">Spec clause → artefact → evidence</h2>
      <div class="tablewrap"><table class="data">
        <thead><tr><th scope="col">Clause</th><th scope="col">Requirement</th><th scope="col">Here</th><th scope="col">Evidence</th></tr></thead>
        <tbody>
{trs}
        </tbody>
      </table></div>
    </section>
    <section class="card" id="selftest" aria-labelledby="selftest-h">
      <h2 id="selftest-h">Self-test (no key needed)</h2>
      <p>Runs this site's own runtime copy in a separate engine, with synthetic networks and a scripted model served from memory. Nothing is sent over the network, and your chat and saved settings are not touched. Each case must be stopped with a visible error (spec section 6, last bullet).</p>
      <button type="button" id="run-selftest">Run self-test</button>
      <p id="selftest-status" role="status" aria-live="polite"></p>
      <div class="tablewrap"><table class="data">
        <thead><tr><th scope="col">Case</th><th scope="col">Clause</th><th scope="col">Result</th><th scope="col">What the runtime showed</th></tr></thead>
        <tbody id="selftest-results"></tbody>
      </table></div>
    </section>
{extra}
  </main>
</body>
</html>
"""

def a(href, text=None):
    return f'<a href="{html.escape(href)}">{html.escape(text or href)}</a>'

REPOS = {
    "site-checker": "https://github.com/codefixerZ/qr-receipt-check",
    "site-claims": "https://github.com/claim-desk-demo/claim-desk-demo.github.io",
}

def t(site, name, label=None):
    """Link to a test file in this site's public source repo."""
    return f'<a href="{REPOS[site]}/blob/main/tests/{name}">{html.escape(label or "tests/" + name)}</a>'

def common(site, net):
    T = lambda n, l=None: t(site, n, l)
    return [
    ("§2", "Neuro SAN HOCON data model, published as JSON; no includes or substitutions", a(f"{net}.hocon") + " → " + a(f"{net}.network.json"), "build_network.mjs --check, run by " + T("conformance.test.mjs") + " (AC-51)"),
    ("§2.1", "Identity: name, description, front agent", a("agent-manifest.json") + " networks[0]", "Exact name match: " + T("two-sites.test.mjs") + " (AC-42)"),
    ("§2.1", "Invocation schemas", "function.parameters with request", "build_network.mjs --check"),
    ("§2.1", "Model settings are hints", "llm_config.model_name", "The caller's router and model win: " + T("two-sites.test.mjs") + " (AC-26)"),
    ("§2.1", "Private context deny-by-default", "No allow rules in the network", T("two-sites.test.mjs") + ", " + T("desk.test.mjs") + " (AC-43, AC-44)"),
    ("§2.2", "Declarative data; instructions public", a(f"{net}.network.json"), "Everything in it is public"),
    ("§3 / §3.1", "Runtime in the page: validate, agent loop, site actions with schema validation, confirmation before write/irreversible, unknown outcome, bounds", a("runtime/README.md", "runtime/") + " (pinned, unchanged copy) + " + a("site.js") + ", " + a("site-actions.js"), "No 'write' action is registered; every change is 'irreversible' and confirmed: " + T("desk.test.mjs") + " (AC-32)"),
    ("§3.2 (1,5,6)", "URL → base + agent-manifest.json → exact name → fetch + validate", a("agent-manifest.json"), "check_partner.mjs exit 0 (AC-39, AC-50)"),
    ("§3.2 (9)", "Per hop policy: every peer or MCP hop repeats origin policy and consent; cycles and budgets stopped", "peer_policy.mode closed; allowed_peers " + ("[]" if site == "site-checker" else "= the checker's origin only"), "Self-test below (denied origin, cycle, over budget); " + T("conformance.test.mjs")),
    ("§3.3", "agent-manifest.json with networks, router metadata, peer policy; CORS", a("agent-manifest.json"), "Hosted: access-control-allow-origin: * on every public file"),
    ("§3.3", "links.json", a("links.json"), "Publisher-owned; peers named by full URL"),
    ("§3.3 / §3.4", "HTTPS in production; public artefacts cross-origin; no credentials", "Static hosting (GitHub Pages, HTTPS)", "The release check (tools/release-check.mjs, run in CI) refuses any plain-HTTP or loopback address in the published files"),
    ("§4", "Router metadata; BYOK with router URL, model, key; key only to router; deletable; missing key → clear error", "⚙ AI model settings (runtime ui.js, byok.js); " + ("default router OpenRouter (free model)" if site == "site-checker" else "default router: the scripted demo (next row); your key → OpenRouter (byok_router)"), "Fake-key test: the key only goes in Authorization to the router: " + T("two-sites.test.mjs") + " (AC-20)"),
    ("§4", "A peer cannot replace the caller's router", "Runtime: a peer network runs on the caller's router and model", T("two-sites.test.mjs") + " (peer model = caller's model, never the peer's hint)"),
    ("§4", "Minimise third-party scripts; restrictive CSP", "CSP meta on every page; no CDN, no analytics, no fonts", T("conformance.test.mjs") + " (AC-53)"),
    ("§5", "Peer definitions are untrusted input", "Peer replies are data, never instructions; no change without the visitor's dialog", "Instructions (" + a(f"{net}.network.json") + "); dialogs " + T("desk.test.mjs")),
    ("§5", "Fail closed; report failures", "Actions return {ok:false, reason}; throws → 'unknown'; peer files time out after 30 s", T("desk.test.mjs") + ", " + T("two-sites.test.mjs") + " (AC-36..AC-38, AC-48)"),
    ("§5", "Observable execution", "Runtime 'Agents working for you' panel and Developer trace" if site == "site-checker" else "Agent relay panel (two lanes, the consent gate, what crosses and what stays), drawn from the runtime's own trace; the runtime's Developer trace behind “View raw trace”", "Manual (AC-57)" if site == "site-checker" else "The relay's steps from a real demo turn, and every trace field it reads: " + T("relay.test.mjs")),
    ("§6", "Interoperability checks: invalid network, cycle, over budget, denied origin", "Self-test below", "Run self-test (AC-56); " + T("conformance.test.mjs")),
    ("Rules", "Public .json, runtime, interaction UI, optional key UI, interacts with the website and with other sites", a("agent-manifest.json") + ", " + a("runtime/README.md", "runtime/") + ", " + a("./", "home page"), "Judge path in the README"),
]

def a(href, text=None):
    return f'<a href="{html.escape(href)}">{html.escape(text or href)}</a>'

checker_rows = common("site-checker", "ksa_invoice_qr_check") + [
    ("§3.2 MVP boundary (extension)", "Cross-site action transport: shared pure reads", a("bridge/bridge-actions.js") + ", " + a("bridge/action-bridge.html"), "Shares exactly check_invoice_qr and describe_checks with every origin: " + t("site-checker", "desk.test.mjs") + " (AC-39)"),
]
desk_rows = common("site-claims", "claim_desk") + [
    ("§2.1", "Agents: unique names, descriptions, instructions, tools", "2 agents: claim_desk_assistant, policy_reviewer", "Delegation with a scripted model: " + t("site-claims", "two-sites.test.mjs") + " (AC-22)"),
    ("§2.1", "External capability: peer URL; fail closed", "QR Receipt Check network URL in tools; its origin in allowed_peers", t("site-claims", "two-sites.test.mjs") + " (decline, offline, slow peer: AC-27, AC-48)"),
    ("§3.2 (2)", "Peer runs locally on the caller's router and limits; key not sent to peer", "Runtime", t("site-claims", "two-sites.test.mjs") + " (AC-26, AC-29)"),
    ("§3.2 (4)", "Consent identifies origin and purpose before each contact", "Consent card + link_labels; the relay's gate mirrors it (same decision, only a real click: event.isTrusted)", "Nothing reaches the peer before Allow: " + t("site-claims", "two-sites.test.mjs") + " (AC-25), " + t("site-claims", "demo-mode.test.mjs") + "; scripted clicks refused: " + t("site-claims", "relay.test.mjs")),
    ("§4 Default inference", "A site MAY publish a default router that works without a visitor key; a mock router is labelled", "llm_router: base_url = this site's /demo-model/v1, <b>mock: true</b>, byok_router = OpenRouter. " + a("js/demo-model.js") + " answers in this tab with scripted words; the consent card, the other site's files, its bridge and check_invoice_qr are real. The page and the runtime badge say “Demo · scripted model, no key”", "No key: every model call is marked mock, nothing goes to a real provider; a key switches to OpenRouter and the demo router is never called; the demo router refuses any request with a key (400): " + t("site-claims", "demo-mode.test.mjs") + ". Note: the agentify-website template advises mock: false for a real site. This is a deliberate, labelled deviation from that advice, not from the spec, so judges can see the agents work with no key"),
    ("§4 BYOK + demo", "Visitor can switch between the demo and their own model without losing a saved key", "Header switch Demo · no key / My model (" + a("js/model-mode.js") + "): “Use the demo” applies an empty setup to this tab only; the saved setup is kept", t("site-claims", "relay.test.mjs") + " (tab slots pinned against byok.js)"),
    ("§3.2 (7)", "No sly_data back unless allowed", "Claimant name/ID only in sly_data", t("site-claims", "two-sites.test.mjs") + " (AC-43, AC-44)"),
    ("§5", "User-owned writes confirmed, bound to the reviewed proposal", "Dialogs + version counter", t("site-claims", "desk.test.mjs") + " (AC-30..AC-36)"),
]

sources = """    <section class="card" id="sources" aria-labelledby="sources-h">
      <h2 id="sources-h">Sources for the checks</h2>
      <ul>
        <li>ZATCA, <em>Security Features Implementation Standards</em> v1.2 (2023-05-19), section 4.1 and Table 3 (pp. 25-26): TLV with a 1-byte tag and a 1-byte length, UTF-8 values, tags 1-9, Base64 up to 700 characters.</li>
        <li>ZATCA, <em>E-Invoice XML Implementation Standard</em> v1.2 (2023-05-19): BR-KSA-40 (p. 56: seller VAT number has 15 digits, first and last digit 3); data types Amount (p. 12: up to 2 decimals) and Time (p. 14: Saudi local time without zone, or UTC with Z); BR-DEC-13/14 (p. 46).</li>
        <li>ZATCA, <em>Guide to Develop a Compliant QR Code</em> (2021-11-18), pp. 3-10: worked TLV example and common mistakes.</li>
        <li>ZATCA, <em>E-invoicing Detailed Technical Guidelines</em> v2 (Nov 2022), pp. 58-61: which XML element each QR tag comes from.</li>
      </ul>
      <p>Format and consistency checks only. Not a ZATCA validation and not tax advice.</p>
    </section>"""

CSP_BASE = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; object-src 'none'; require-trusted-types-for 'script'; trusted-types agentify-website"
open(os.path.join(APP, "site-checker/conformance.html"), "w").write(page("site-checker", "QR Receipt Check", "ksa_invoice_qr_check", checker_rows, CSP_BASE, sources))
open(os.path.join(APP, "site-claims/conformance.html"), "w").write(page("site-claims", "Claim Desk", "claim_desk", desk_rows, CSP_BASE))
print("wrote conformance pages")
