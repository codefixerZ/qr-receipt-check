// Claim Desk page script: file intake and decoding, the receipts ledger, the summary strip,
// finalising and export. Every rule lives in js/desk-page.js; this file only renders and
// calls it. The page works with no assistant and no AI.
import { DeskPage, CATEGORIES, MAX_RECEIPTS } from "./desk-page.js";
import { PolicyStore } from "./policy-store.js";
import { decodeFromBlob, NOT_IMAGE } from "./qr-decode.js";
import { LIB_VERSION, DISCLAIMER, revealHidden } from "./qrcheck-lib.js";
import { DIALOGS, reviewDetails } from "./desk-dialogs.js";
import { AssistantMount } from "./assistant-mount.js";
import { el, verdictBadge, clear, append } from "./render.js";

const page = DeskPage.page;
const $ = (id) => document.getElementById(id);
const IMAGE_TYPES = /^image\/(png|jpeg|webp)$/;
const VERDICTS = ["Pass", "Warning", "Fail", "Unreadable"];
let busy = false;
// The receipt whose last typed amount was refused, so the message clears on the next valid edit.
let amountError = null;
// The receipt whose exclusion reason is being typed, if any.
let excludingId = null;
// The last focused control, so a re-render can put focus back where the visitor was.
let lastFocusId = null;
document.addEventListener("focusin", (e) => { if (e.target?.id) lastFocusId = e.target.id; });
// Receipt id -> object URL of its image, for the ledger thumbnail. Revoked on reset.
const thumbs = new Map();

function say(text) {
  $("status").textContent = text;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

// Yield between receipts so the page stays responsive. A timer, not requestAnimationFrame,
// so decoding continues while the tab is in the background (QA O-4).
function nextFrame() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function forgetThumbs() {
  for (const url of thumbs.values()) URL.revokeObjectURL(url);
  thumbs.clear();
}

/**
 * Decode and add files. Non-images are refused by name; past 30 the rest are refused.
 *
 * :param entries: [{file: name, blob, claimed?, category?}].
 */
async function addFiles(entries, { samples = false } = {}) {
  if (busy) return;
  if (page.final) {
    say("This claim is final. Start a new claim to add receipts.");
    return;
  }
  busy = true;
  const notes = [];
  // R2-04: the visitor's own photos are aged against today, not the sample claim's date.
  if (!samples && page.claimDate !== null && entries.length) {
    page.setClaimDate(null);
    notes.push("The claim date is now today, because you added your own receipts.");
  }
  const room = MAX_RECEIPTS - page.receipts.length;
  const accepted = [];
  for (const entry of entries) {
    if (entry.blob.type && !IMAGE_TYPES.test(entry.blob.type)) {
      notes.push(`${entry.file}: not an image (only PNG, JPEG or WebP photos).`);
      continue;
    }
    accepted.push(entry);
  }
  const over = accepted.length - Math.max(0, room);
  const toRead = over > 0 ? accepted.slice(0, Math.max(0, room)) : accepted;
  const decoded = [];
  const blobs = [];
  for (let i = 0; i < toRead.length; i++) {
    say(`Reading ${plural(toRead.length, "receipt")}… ${i + 1} of ${toRead.length}`);
    await nextFrame();
    const res = await decodeFromBlob(toRead[i].blob, globalThis.jsQR);
    if (!res.ok && res.reason === NOT_IMAGE) {
      // QA-15: a file the browser cannot read as an image (any or no MIME type) is refused
      // by name, not added as an Unreadable receipt.
      notes.push(`${toRead[i].file}: not an image (only PNG, JPEG or WebP photos).`);
      continue;
    }
    decoded.push({
      file: toRead[i].file,
      payload: res.ok ? res.text : null,
      readError: res.ok ? null : "No QR code found in this image.",
      claimed: toRead[i].claimed ?? "",
      category: toRead[i].category,
    });
    blobs.push(toRead[i].blob);
  }
  const firstId = page.nextId;
  const result = page.addReceipts(decoded);
  for (let k = 0; k < (result.added || 0); k++) thumbs.set(firstId + k, URL.createObjectURL(blobs[k]));
  render();
  if (over > 0) notes.push(`Up to ${MAX_RECEIPTS} receipts per claim: ${over} not added.`);
  say([`${plural(result.added || 0, "receipt")} added.`, ...notes].join(" "));
  busy = false;
}

// "Save and start" in AI model settings reloads the page. Only the public sample pack is
// remembered for this tab (a flag, no receipt data), so the judge path survives it.
const SAMPLE_FLAG = "claimDesk.samplePack";
function rememberSamples(on) {
  try {
    if (on) sessionStorage.setItem(SAMPLE_FLAG, "1");
    else sessionStorage.removeItem(SAMPLE_FLAG);
  } catch {
    // Storage can be off; the visitor then loads the samples again.
  }
}

/**
 * Ask before throwing away a claim (QA-04). A final claim needs explicit confirmation.
 *
 * :return: A promise of true when there is nothing to lose or the visitor confirmed.
 */
async function confirmDiscard() {
  if (!page.receipts.length) return true;
  const final = page.final;
  const ok = await new Promise((resolve) => AssistantMount.openDialog({
    title: final ? `Discard claim ${final.reference}?` : "Discard this claim?",
    sentence: final
      ? "This claim is final. Its reference, CSV and summary are only in this tab and will be gone. Download the CSV first if you need it."
      : `The ${plural(page.receipts.length, "receipt")} and the amounts you typed will be removed from this page.`,
    details: final
      ? { "Reference": final.reference, "Receipts": String(final.totals.included + final.totals.excluded) }
      : { "Receipts": String(page.receipts.length) },
    exact: "Nothing is sent anywhere; this only clears this page.",
    confirm: final ? "Discard claim" : "Discard receipts",
    decline: "Keep the claim",
  }, resolve));
  if (!ok) return false;
  forgetThumbs();
  return page.reset({ discardFinal: true }).ok;
}

async function loadSamples({ confirm = true } = {}) {
  if (confirm && !(await confirmDiscard())) {
    say("Kept the current claim.");
    return;
  }
  say("Loading sample receipts…");
  rememberSamples(true);
  try {
    const base = new URL("../samples/", import.meta.url);
    const list = await (await fetch(new URL("samples.json", base))).json();
    const entries = [];
    for (const r of list.receipts) {
      const blob = await (await fetch(new URL(r.file, base))).blob();
      entries.push({ file: r.file, blob, claimed: r.claimed, category: r.category });
    }
    if (page.receipts.length) {
      forgetThumbs();
      page.reset({ discardFinal: true });
    }
    // QA-06: the sample claim has a fixed claim date, so its policy answer never ages.
    page.setClaimDate(list.claim_date ? Date.parse(`${list.claim_date}T12:00:00Z`) : null);
    await addFiles(entries, { samples: true });
  } catch (error) {
    say(`The sample receipts could not load: ${error.message}`);
  }
}

// Short findings for the ledger (UI-DESIGN A.9). Each keeps its check or rule ID and the key
// fact; the full messages are in the row's details.
function shortFinding(check, row) {
  switch (check.id) {
    case "C01": return row.verdict === "Unreadable" && /QR code/.test(check.message) ? "No QR code found" : "QR text is not base64";
    case "C02": return "QR data is cut off or malformed";
    case "C03": return "Required QR fields missing or out of order";
    case "C04": return check.status === "warning" ? "Hidden characters in seller name" : "Seller name unreadable";
    case "C05": return "VAT number format";
    case "C06": return check.status === "warning" ? "Timestamp format or date" : "Timestamp invalid or in the future";
    case "C07": return "Total or VAT not a valid amount";
    case "C08": return "VAT not 15/115 (may be zero-rated items)";
    case "C11": {
      const m = /Claimed ([\d.]+) SAR, but the QR total is ([\d.]+)/.exec(check.message);
      return m ? `Claimed ${m[1]} ≠ QR ${m[2]}` : "Claimed amount ≠ QR total";
    }
    case "C12": return check.message.replace(/\.$/, "");
    default: return check.message;
  }
}

function policyShort(flag, receipt) {
  if (flag.rule === "P1") return "Fail/unreadable can't be claimed";
  if (flag.rule === "P2") {
    const cap = page.policy?.rules?.P2?.caps_sar?.[receipt.category];
    return `Over ${receipt.category.replace("_", " ")} cap${cap !== undefined ? ` (${cap.toFixed(2)})` : ""}`;
  }
  if (flag.rule === "P3") return "Older than 90 days";
  return flag.message;
}

function findingsCell(receipt, row, summary) {
  const problems = row.checks.filter((c) => c.status === "fail" || c.status === "warning" || (c.id === "C11" && c.status === "warning"));
  const items = [];
  for (const c of problems) {
    items.push(el("li", { class: `finding f-${c.status}` }, el("span", { class: "mono id", text: c.id }), " ", el("span", { dir: "auto", text: shortFinding(c, row) })));
  }
  for (const f of summary.policy_flags) {
    items.push(el("li", { class: "finding f-policy" }, el("span", { class: "chip policy-chip", text: f.rule }), " ", el("span", { text: policyShort(f, receipt) })));
  }
  const detail = el("details", { class: "row-detail" },
    el("summary", { id: `detail-${receipt.id}`, "aria-label": `Details of receipt ${receipt.id}`, text: "Details" }),
    el("dl", {},
      el("dt", { text: "Seller" }), el("dd", { dir: "auto", text: revealHidden(row.fields.seller_name ?? "—") }),
      el("dt", { text: "VAT number" }), el("dd", { class: "mono", text: row.fields.vat_number ?? "—" }),
      el("dt", { text: "Timestamp" }), el("dd", { class: "mono", text: row.fields.timestamp ?? "—" }),
      el("dt", { text: "VAT (SAR)" }), el("dd", { class: "mono", text: row.fields.vat ?? "—" }),
      el("dt", { text: "File" }), el("dd", { class: "mono", text: receipt.file }),
      receipt.excluded ? el("dt", { text: "Excluded because" }) : null,
      receipt.excluded ? el("dd", { dir: "auto", text: revealHidden(receipt.excludeReason) }) : null),
    el("ul", { class: "check-list" }, ...row.checks.filter((c) => c.status !== "pass").map((c) =>
      el("li", {}, el("span", { class: "mono id", text: `${c.id} ${c.status}` }), " ", el("span", { dir: "auto", text: c.message })))),
    summary.policy_flags.length ? el("ul", { class: "check-list" }, ...summary.policy_flags.map((f) =>
      el("li", {}, el("span", { class: "mono id", text: f.rule }), " ", el("span", { text: f.message })))) : null);
  return el("td", { class: "findings" },
    items.length ? el("ul", { class: "findings-list" }, ...items) : el("span", { class: "muted", text: "No problems" }),
    detail);
}

function receiptCell(receipt, row) {
  const src = thumbs.get(receipt.id);
  return el("td", { class: "receipt-cell" },
    src ? el("img", { class: "thumb", src, alt: "", width: 32, height: 40 }) : el("span", { class: "thumb thumb-empty", "aria-hidden": "true" }),
    el("span", { class: "receipt-text" },
      el("bdi", { class: "seller", title: revealHidden(row.fields.seller_name ?? ""), text: revealHidden(row.fields.seller_name ?? "No QR data") }),
      el("span", { class: "file", title: receipt.file, text: receipt.file })));
}

function render() {
  const tbody = $("receipt-rows");
  clear(tbody);
  const state = page.getState();
  const rows = page.rows();
  const locked = !!page.final;
  const has = page.receipts.length > 0;
  $("empty-state").hidden = has;
  $("ledger-wrap").hidden = !has;
  $("summary").hidden = !has;
  $("drop").classList.toggle("compact", has);
  const touched = page.touched;
  page.touched = null;
  page.receipts.forEach((r, i) => {
    const row = rows[i];
    const summary = state.receipts[i];
    const claimed = locked
      ? el("span", { class: "num-text", text: r.claimed || "—" })
      : el("input", {
        id: `claimed-${r.id}`, type: "text", inputmode: "decimal", size: 7, value: r.claimed,
        "aria-label": `Claimed amount for receipt ${r.id}`,
        onchange: (e) => {
          // QA-12: re-render after the browser has moved focus (Tab), then restore that focus.
          const input = e.target;
          const value = input.value;
          setTimeout(() => {
            const res = page.setClaimed(r.id, value);
            if (res.ok) {
              // A valid edit on any row clears a stale "not an amount" message.
              if (amountError !== null) say("");
              amountError = null;
              return;
            }
            // R2-03: a refused amount is not kept in the field; the claim keeps its value.
            amountError = r.id;
            input.value = r.claimed;
            input.setAttribute("aria-invalid", "true");
            say(`Receipt ${r.id}: "${value.slice(0, 20)}" is not an amount. ${res.reason} Kept ${r.claimed || "no amount"}.`);
          }, 0);
        },
      });
    const category = locked
      ? el("span", { text: r.category.replace("_", " ") })
      : el("select", {
        id: `category-${r.id}`, "aria-label": `Category of receipt ${r.id}`,
        onchange: (e) => {
          const res = page.setCategory({ id: r.id, category: e.target.value });
          if (!res.ok) say(res.reason);
        },
      }, ...CATEGORIES.map((c) => el("option", { value: c, selected: c === r.category, text: c.replace("_", " ") })));
    let actions = null;
    if (r.excluded) {
      actions = el("div", {},
        el("div", { class: "small excluded-reason", dir: "auto", title: revealHidden(r.excludeReason), text: `Excluded: ${revealHidden(r.excludeReason)}` }),
        locked ? null : el("button", { type: "button", class: "link-button", id: `include-${r.id}`, "aria-label": `Put back receipt ${r.id}`, onclick: () => page.include(r.id), text: "Put back" }));
    } else if (excludingId === r.id) {
      actions = el("div", { class: "exclude-form" },
        el("label", { for: `reason-${r.id}`, text: "Reason (goes in the CSV)" }),
        el("input", {
          id: `reason-${r.id}`, type: "text", maxlength: 200,
          // Enter excludes, Escape keeps the receipt.
          onkeydown: (e) => {
            if (e.key === "Enter") { e.preventDefault(); excludeFromPage(r.id); }
            if (e.key === "Escape") { e.preventDefault(); excludingId = null; lastFocusId = `exclude-${r.id}`; render(); }
          },
        }),
        el("div", { class: "row" },
          el("button", { type: "button", id: `exclude-confirm-${r.id}`, onclick: () => excludeFromPage(r.id), text: "Exclude receipt" }),
          el("button", { type: "button", class: "secondary", id: `exclude-cancel-${r.id}`, onclick: () => { excludingId = null; lastFocusId = `exclude-${r.id}`; render(); }, text: "Keep it" })));
    } else if (!locked) {
      actions = el("button", { type: "button", class: "link-button", id: `exclude-${r.id}`, "aria-label": `Exclude receipt ${r.id}`, onclick: () => { excludingId = r.id; lastFocusId = `reason-${r.id}`; render(); }, text: "⋯ Exclude" });
    }
    const tr = el("tr", { id: `row-${r.id}`, class: r.excluded ? "excluded" : "" },
      el("td", { class: "c-num", text: r.id }),
      receiptCell(r, row),
      el("td", { class: "num", text: row.fields.total ?? "—" }),
      el("td", { class: "num" }, claimed),
      el("td", { class: "verdict-cell" }, verdictBadge(row.verdict)),
      findingsCell(r, row, summary),
      el("td", {}, category),
      el("td", { class: "actions" }, actions));
    tbody.append(tr);
    if (touched === r.id) highlight(tr);
  });
  setTimeout(() => {
    const active = document.activeElement;
    if ((!active || active === document.body) && lastFocusId && $(lastFocusId)) $(lastFocusId).focus();
  }, 0);
  renderSummary(rows);
  renderFinal(touched === "final");
}

/** UI-DESIGN A.7: the row an agent just changed (after the visitor confirmed) scrolls into view and glows. */
function highlight(node) {
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  node.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  if (reduce) return;
  node.classList.remove("touched");
  void node.offsetWidth;
  node.classList.add("touched");
}

function renderSummary(rows) {
  const counts = Object.fromEntries(VERDICTS.map((v) => [v, 0]));
  for (const row of rows) counts[row.verdict] += 1;
  const total = rows.length || 1;
  const box = $("summary-counts");
  clear(box);
  append(box, el("span", { class: "count-total" }, el("strong", { text: String(rows.length) }), ` ${rows.length === 1 ? "receipt" : "receipts"}`),
    ...VERDICTS.map((v) => el("span", { class: `count-chip v-${v.toLowerCase()}` }, verdictBadge(v), el("strong", { text: String(counts[v]) }))));
  const tally = $("tally");
  clear(tally);
  tally.setAttribute("aria-label", VERDICTS.map((v) => `${counts[v]} ${v.toLowerCase()}`).join(", "));
  for (const v of VERDICTS) {
    if (counts[v]) tally.append(el("span", { class: `seg seg-${v.toLowerCase()}`, style: `width:${(100 * counts[v]) / total}%` }));
  }
  const t = page.totals();
  const totals = $("totals");
  clear(totals);
  append(totals,
    el("span", { text: `Included ${t.included_total_sar} SAR` }),
    el("span", { class: "muted", text: ` · ${t.included} included, ${t.excluded} excluded` }),
    t.problems_included ? el("span", { class: "v-fail", text: ` · ${t.problems_included} with problems still included` }) : null,
    el("span", { class: "muted claim-date", text: ` · Claim date ${claimDateText()}` }));
  $("finalize").hidden = !!page.final;
  $("finalize").disabled = !rows.length;
}

/** R2-04: the date policy ages are measured on, shown in the summary strip. */
function claimDateText() {
  const opts = { day: "numeric", month: "short", year: "numeric" };
  if (page.claimDate !== null) return `${new Date(page.claimDate).toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" })} (sample claim)`;
  return `${new Date(page.referenceTime()).toLocaleDateString("en-GB", opts)} (today)`;
}

function excludeFromPage(id) {
  const res = page.exclude({ id, reason: $(`reason-${id}`)?.value || "" });
  if (!res.ok) {
    say(res.reason);
    return;
  }
  excludingId = null;
  lastFocusId = `include-${id}`;
  say(`Receipt ${id} excluded.`);
}

async function finalizeFromButton() {
  const args = page.finalizeArgs();
  const details = reviewDetails("finalize_claim", args);
  if (details.refusal) {
    say(details.refusal);
    return;
  }
  const ok = await new Promise((resolve) => AssistantMount.openDialog({
    ...DIALOGS.finalize_claim,
    details: { ...details, "Site": location.origin },
    exact: `finalize_claim on ${location.origin} (irreversible)\n${JSON.stringify(args, null, 2)}`,
  }, resolve));
  if (!ok) {
    say("Not finalised. Nothing changed.");
    return;
  }
  try {
    const res = page.finalize(args);
    say(res.ok ? `Claim finalised: ${res.reference}.` : res.reason);
    // R2-02: the Finalise button is gone; put focus on the result's first action.
    if (res.ok) setTimeout(() => $("download-csv")?.focus(), 0);
  } catch (error) {
    // AC-38: report the outcome as unknown; never repeat it automatically.
    say(`Finalising failed part-way; the outcome is unknown (${error.message}). Do not finalise again: reload the page and check.`);
  }
}

let csvUrl = null;
function renderFinal(touched = false) {
  const area = $("final-area");
  clear(area);
  if (page.finalizeUnknown) {
    area.append(el("div", { class: "error-box", role: "alert" },
      el("strong", { text: "Outcome unknown. " }),
      `The last attempt to finalise stopped part-way (${page.finalizeUnknown}). It will not be repeated automatically. Reload the page and check before you try again.`));
    return;
  }
  if (!page.final) return;
  if (csvUrl) URL.revokeObjectURL(csvUrl);
  // QA-11: a UTF-8 byte order mark so Excel shows Arabic names; it is not part of the hashed rows.
  csvUrl = URL.createObjectURL(new Blob(["\uFEFF", page.final.csv], { type: "text/csv;charset=utf-8" }));
  const box = el("div", { class: "final-box", id: "final-box" },
    el("div", { class: "stamp" }, el("span", { class: "stamp-label", text: "Final" }), el("span", { class: "stamp-ref", text: page.final.reference })),
    el("p", { text: `${plural(page.final.totals.included, "receipt")} included (${page.final.totals.included_total_sar} SAR), ${page.final.totals.excluded} excluded. Finalised ${page.final.finalizedAt.replace("T", " ").slice(0, 16)} UTC.` }),
    el("p", { class: "small mono", text: `SHA-256 of the CSV rows: ${page.final.rowsSha256}` }),
    el("p", { class: "small", text: `Checks by qrcheck-lib v${LIB_VERSION}. ${DISCLAIMER}` }),
    el("div", { class: "row no-print" },
      el("a", { class: "button", id: "download-csv", href: csvUrl, download: `${page.final.reference}.csv`, text: "Download CSV" }),
      el("button", { type: "button", class: "secondary", onclick: () => window.print(), text: "Print summary" })));
  area.append(box);
  if (touched) highlight(box);
}

function start() {
  $("lib-version").textContent = LIB_VERSION;
  $("disclaimer").textContent = DISCLAIMER;
  page.partnerPage = $("checker-link").href;
  page.onChange(render);
  PolicyStore.load().then(() => render());
  $("load-samples").addEventListener("click", () => loadSamples());
  $("new-claim").addEventListener("click", async () => {
    if (!(await confirmDiscard())) {
      say("Kept the current claim.");
      return;
    }
    rememberSamples(false);
    forgetThumbs();
    page.reset({ discardFinal: true });
    say("New claim started.");
  });
  $("finalize").addEventListener("click", finalizeFromButton);
  $("files").addEventListener("change", (e) => {
    rememberSamples(false);
    addFiles([...e.target.files].map((f) => ({ file: f.name, blob: f })));
    e.target.value = "";
  });
  // The whole claim card accepts dropped photos.
  const card = $("claim");
  card.addEventListener("dragover", (e) => { e.preventDefault(); card.classList.add("over"); });
  card.addEventListener("dragleave", (e) => { if (!card.contains(e.relatedTarget)) card.classList.remove("over"); });
  card.addEventListener("drop", (e) => {
    e.preventDefault();
    card.classList.remove("over");
    rememberSamples(false);
    addFiles([...(e.dataTransfer?.files || [])].map((f) => ({ file: f.name, blob: f })));
  });
  const sync = () => page.setClaimant($("claimant-name").value, $("employee-id").value);
  $("claimant-name").addEventListener("input", sync);
  $("employee-id").addEventListener("input", sync);
  render();
  let reload = false;
  try { reload = sessionStorage.getItem(SAMPLE_FLAG) === "1"; } catch { reload = false; }
  if (reload) loadSamples({ confirm: false }).then(() => say("Sample receipts loaded again after the page restarted (claimed-amount edits are not kept)."));
}

start();
