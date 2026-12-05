// QR Receipt Check page script: wires the paste box, the image drop and the result table
// to the page object (js/checker-page.js). The page works without the assistant.
import { CheckerPage } from "./checker-page.js";
import { decodeFromBlob } from "./qr-decode.js";
import { LIB_VERSION, DISCLAIMER, revealHidden } from "./qrcheck-lib.js";
import { el, verdictBadge, clear, append } from "./render.js";

const EXAMPLE = "AR9EZXNlcnQgTGFyayBGdWVsIFN0YXRpb24gKGRlbW8pAg8zMTExMTExMTExMDAwMDMDFDIwMjYtMTEtMjBUMDg6MTU6MDBaBAYxMTUuMDAFBTE1LjAw";
const page = CheckerPage.page;
const VERDICT_SENTENCE = {
  Pass: "Every format and consistency check passed.",
  Warning: "Readable, with a point to look at.",
  Fail: "At least one check failed.",
};
const $ = (id) => document.getElementById(id);

function receiptCard(f) {
  return el("div", { class: "receipt-card", "aria-label": "Decoded QR fields" },
    el("div", { class: "seller" }, el("bdi", { text: revealHidden(f.seller_name ?? "—") })),
    el("div", { class: "line" }, el("span", { text: "VAT No." }), el("span", { text: f.vat_number ?? "—" })),
    el("div", { class: "line" }, el("span", { text: "Time" }), el("span", { text: f.timestamp ?? "—" })),
    el("div", { class: "rule" }),
    el("div", { class: "line" }, el("strong", { text: "Total incl. VAT" }), el("strong", { text: `${f.total ?? "—"} SAR` })),
    el("div", { class: "line" }, el("span", { text: "VAT" }), el("span", { text: `${f.vat ?? "—"} SAR` })),
    el("div", { class: "line small" }, el("span", { text: "Phase 2 fields" }), el("span", { text: f.phase2_present ? "present (signature not checked)" : "none" })));
}

function renderResults() {
  const area = $("result-area");
  clear(area);
  for (const r of page.results) {
    const fields = r.fields || {};
    const readable = r.verdict !== "Unreadable";
    const problems = r.checks.filter((c) => c.status === "fail" || c.status === "warning").length;
    append(area,
      el("div", { class: `verdict-banner v-${r.verdict.toLowerCase()}` },
        verdictBadge(r.verdict),
        el("span", { class: "vb-text", text: readable ? `${r.source} · ${plural(r.checks.length, "check")}, ${plural(problems, "problem")}. ${VERDICT_SENTENCE[r.verdict] || ""}` : `${r.source} · ${r.checks[0]?.message ?? ""}` })),
      el("div", { class: "result-body" },
      readable ? receiptCard(fields) : null,
      el("div", { class: "tablewrap" }, el("table", { class: "data" },
        el("caption", { class: "skip", text: "Checks" }),
        el("thead", {}, el("tr", {}, el("th", { scope: "col", text: "Check" }), el("th", { scope: "col", text: "Status" }), el("th", { scope: "col", text: "Message" }))),
        el("tbody", {}, ...r.checks.map((c) => el("tr", {}, el("td", { class: "mono", text: c.id }), el("td", {}, verdictBadge(c.status)), el("td", { dir: "auto", text: c.message }))))))),
    );
  }
  $("status").textContent = page.results.length === 1
    ? `Checked: ${page.results[0].verdict}.`
    : `Checked ${page.results.length} QR texts.`;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function runCheck() {
  const started = performance.now();
  page.check($("qr-text").value, $("claimed").value.trim() || undefined, "Pasted QR");
  $("status").textContent += ` (${Math.round(performance.now() - started)} ms)`;
}

async function checkFile(file) {
  $("status").textContent = `Reading ${file.name}…`;
  const res = await decodeFromBlob(file, globalThis.jsQR);
  if (!res.ok) {
    page.showUnreadable(file.name, res.reason);
    return;
  }
  $("qr-text").value = res.text;
  page.check(res.text, $("claimed").value.trim() || undefined, file.name);
}

function start() {
  page.onChange(renderResults);
  $("lib-version").textContent = LIB_VERSION;
  $("disclaimer").textContent = DISCLAIMER;
  $("check-btn").addEventListener("click", runCheck);
  // UI-REVIEW-2 problem 9: the example runs the check, so the result shows at once.
  $("use-example").addEventListener("click", () => {
    $("qr-text").value = EXAMPLE;
    runCheck();
    $("results").scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  });
  for (const id of ["file", "camera"]) {
    $(id).addEventListener("change", (e) => { const f = e.target.files?.[0]; if (f) checkFile(f); e.target.value = ""; });
  }
  // "Scan with camera" is for phones and tablets; a desktop file picker would only repeat "Choose a photo".
  const touch = window.matchMedia?.("(pointer: coarse)").matches;
  if (!touch) $("camera-label").hidden = $("camera-note").hidden = true;
  const drop = $("drop");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    const f = e.dataTransfer?.files?.[0];
    if (f) checkFile(f);
  });
  const openCall = () => { const d = $("call").querySelector("details"); if (d) d.open = true; };
  document.querySelector('a[href="#call"]')?.addEventListener("click", openCall);
  if (location.hash === "#call") openCall();
  const base = new URL("./", document.baseURI);
  const networkUrl = new URL("ksa_invoice_qr_check", base).href;
  $("network-url").textContent = networkUrl;
  $("call-config").textContent = [
    "# In your network's .hocon, on the agent that should ask the checker:",
    `"tools": ["${networkUrl}"]`,
    "",
    "# Top-level, the name your visitors see on the consent card:",
    `"link_labels": { "${networkUrl}": "QR Receipt Check" }`,
    "",
    "# In your agent-manifest.json:",
    `"allowed_peers": ["${base.origin}"]`,
    "",
    "# Content-Security-Policy, if you send one: add to connect-src and frame-src",
    base.origin,
  ].join("\n");
}

start();
