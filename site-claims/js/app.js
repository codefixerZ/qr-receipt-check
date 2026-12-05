// Claim Desk page script: file intake and decoding, the claim panel (total, tally, receipt
// rows), the receipt focus view, finalising and export. Every rule lives in js/desk-page.js;
// this file only renders and calls it. The page works with no assistant and no AI.
// site.js (the assistant, the relay, Demo / My model) uses the DeskUI object exported here.
import { DeskPage, MAX_RECEIPTS } from "./desk-page.js";
import { PolicyStore } from "./policy-store.js";
import { decodeFromBlob, NOT_IMAGE } from "./qr-decode.js";
import { LIB_VERSION, DISCLAIMER, revealHidden } from "./qrcheck-lib.js";
import { DIALOGS, reviewDetails } from "./desk-dialogs.js";
import { AssistantMount } from "./assistant-mount.js";
import { el, clear, append } from "./render.js";
import { ReceiptFocus, shortFinding, policyShort } from "./receipt-focus.js";

const page = DeskPage.page;
const $ = (id) => document.getElementById(id);
const IMAGE_TYPES = /^image\/(png|jpeg|webp)$/;
const VERDICTS = ["Pass", "Warning", "Fail", "Unreadable"];
const GLYPH = { Pass: "✓", Warning: "!", Fail: "✕", Unreadable: "?" };
const reduceMotion = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
let busy = false;
// The receipt whose last typed amount was refused, so the message clears on the next valid edit.
let amountError = null;
// The receipt shown in the focus view.
let selectedId = null;
// The last focused control, so a re-render can put focus back where the visitor was.
let lastFocusId = null;
document.addEventListener("focusin", (e) => { if (e.target?.id) lastFocusId = e.target.id; });
// Receipt id -> object URL of its image, for thumbnails and the focus view. Revoked on reset.
const thumbs = new Map();
// The total shown last, for the 250 ms count-up.
let shownTotal = null;

/** What site.js plugs in: the other site's note for a receipt, and whether the model is the demo. */
export const DeskUI = {
  peerNoteFor: () => null,
  mock: false,
  // The receipt a waiting gate or dialog is about: its row gets the amber outline (item 6).
  pendingId: null,
  render: () => render(),
  select: (id) => select(id),
  ring: (id) => ring(id),
  loadSamples: (options) => loadSamples(options),
  say: (text) => say(text),
  hasOwnReceipts: () => page.receipts.length > 0 && !samplesLoaded(),
};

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
async function addFiles(entries, { samples = false, replace = false, claimDate } = {}) {
  if (busy) return;
  if (page.final && !replace) {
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
  const room = replace ? MAX_RECEIPTS : MAX_RECEIPTS - page.receipts.length;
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
      // QA-15: a file the browser cannot read as an image is refused by name.
      notes.push(`${toRead[i].file}: not an image (only PNG, JPEG or WebP photos).`);
      continue;
    }
    decoded.push({
      file: toRead[i].file,
      payload: res.ok ? res.text : null,
      readError: res.ok ? null : "No QR code found in this image.",
      claimed: toRead[i].claimed ?? "",
      category: toRead[i].category,
      qrBox: res.ok ? res.box : null,
    });
    blobs.push(toRead[i].blob);
  }
  // QA S-05: a replacement swaps the claim only after decoding, in one task, so the page never
  // shows the empty state in between.
  if (replace) {
    forgetThumbs();
    page.reset({ discardFinal: true });
    selectedId = null;
  }
  if (claimDate !== undefined) page.setClaimDate(claimDate);
  const firstId = page.nextId;
  const result = page.addReceipts(decoded);
  for (let k = 0; k < (result.added || 0); k++) thumbs.set(firstId + k, URL.createObjectURL(blobs[k]));
  if (result.added && (selectedId === null || !page.receipts.some((r) => r.id === selectedId))) selectedId = firstId;
  render();
  if (over > 0) notes.push(`Up to ${MAX_RECEIPTS} receipts per claim: ${over} not added.`);
  say([`${plural(result.added || 0, "receipt")} added.`, ...notes].join(" "));
  busy = false;
}

// A page reload (Demo / My model, or Save and start in AI settings) keeps only the public
// sample pack for this tab (a flag, no receipt data), so the judge path survives it.
const SAMPLE_FLAG = "claimDesk.samplePack";
// page.version right after the sample pack loaded; equal means nobody changed it since.
let pristineVersion = null;
function rememberSamples(on) {
  try {
    if (on) sessionStorage.setItem(SAMPLE_FLAG, "1");
    else sessionStorage.removeItem(SAMPLE_FLAG);
  } catch {
    // Storage can be off; the visitor then loads the samples again.
  }
}
// The visitor chose their own claim in this tab ("Use my own receipts", New claim, own photos):
// then the sample pack is not pre-loaded again on reload.
const OWN_FLAG = "claimDesk.ownClaim";
function chooseOwnClaim(on) {
  try {
    if (on) sessionStorage.setItem(OWN_FLAG, "1");
    else sessionStorage.removeItem(OWN_FLAG);
  } catch {
    // Storage can be off; then the samples simply load on the next visit.
  }
}
function ownClaimChosen() {
  try { return sessionStorage.getItem(OWN_FLAG) === "1"; } catch { return false; }
}
function samplesLoaded() {
  try { return sessionStorage.getItem(SAMPLE_FLAG) === "1"; } catch { return false; }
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
  selectedId = null;
  return page.reset({ discardFinal: true }).ok;
}

/**
 * Load the six sample receipts.
 *
 * :param options: {confirm: ask before replacing a claim (default true)}.
 * :return: A promise of true when the samples are in the claim.
 */
async function loadSamples({ confirm = true } = {}) {
  if (confirm && !(await confirmDiscard())) {
    say("Kept the current claim.");
    return false;
  }
  chooseOwnClaim(false);
  // The untouched sample pack is already here (pre-loaded): keep it, nothing to redo (QA S-05).
  if (samplesLoaded() && pristineVersion === page.version && page.receipts.length && !page.final) return true;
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
    // QA-06: the sample claim has a fixed claim date, so its policy answer never ages.
    await addFiles(entries, { samples: true, replace: true, claimDate: list.claim_date ? Date.parse(`${list.claim_date}T12:00:00Z`) : null });
    pristineVersion = page.version;
    return page.receipts.length > 0;
  } catch (error) {
    say(`The sample receipts could not load: ${error.message}`);
    return false;
  }
}

/** The one line under a receipt's seller: category and its main finding. */
function findingLine(receipt, row, summary) {
  if (receipt.excluded) return `excluded by you · “${revealHidden(receipt.excludeReason)}”`;
  const problem = row.checks.find((c) => c.status === "fail") || row.checks.find((c) => c.status === "warning");
  const cat = receipt.category.replace("_", " ");
  if (problem) return `${cat} · ${problem.id} ${shortFinding(problem, row)}`;
  const flag = summary.policy_flags.find((f) => f.rule !== "P1");
  if (flag) return `${cat} · ${flag.rule} ${policyShort(flag, receipt, page.policy)}`;
  return `${cat} · all checks pass`;
}

function stamp(verdict, excluded) {
  if (excluded) return el("span", { class: "stamp excl", text: "Excluded" });
  return el("span", { class: `stamp ${verdict.toLowerCase()}` }, el("span", { "aria-hidden": "true", text: GLYPH[verdict] }), ` ${verdict}`);
}

function select(id) {
  if (!page.receipts.some((r) => r.id === id)) return;
  selectedId = id;
  render();
}

/** UI-REVIEW-2 §3.4: the row the agent touched rings for 2.4 s and scrolls into view. */
function ring(id) {
  const node = $(`row-${id}`);
  if (!node) return;
  node.scrollIntoView?.({ block: "nearest", behavior: reduceMotion() ? "auto" : "smooth" });
  if (reduceMotion()) return;
  node.classList.remove("touched");
  void node.offsetWidth;
  node.classList.add("touched");
}

function render() {
  const list = $("receipt-rows");
  const state = page.getState();
  const rows = page.rows();
  const locked = !!page.final;
  const has = page.receipts.length > 0;
  $("empty-state").hidden = has;
  $("summary").hidden = !has;
  // Problem 6: no "+ Photos" on a final claim.
  $("add-photos").hidden = locked;
  $("drop").hidden = locked;
  $("finalize").hidden = locked || !has;
  $("claim-h").textContent = has ? `Claim · ${plural(page.receipts.length, "receipt")}` : "Claim";
  const touched = page.touched;
  page.touched = null;
  if (typeof touched === "number" && page.receipts.some((r) => r.id === touched)) selectedId = touched;
  if (selectedId !== null && !page.receipts.some((r) => r.id === selectedId)) selectedId = page.receipts[0]?.id ?? null;
  if (selectedId === null && has) selectedId = page.receipts[0].id;
  clear(list);
  page.receipts.forEach((r, i) => {
    const row = rows[i];
    const summary = state.receipts[i];
    const src = thumbs.get(r.id);
    const peer = DeskUI.peerNoteFor(r.id);
    const li = el("li", { class: `rrow${r.id === selectedId ? " sel" : ""}${r.excluded ? " excluded" : ""}${DeskUI.pendingId === r.id ? " gate" : ""}`, id: `row-${r.id}` },
      el("button", {
        type: "button", class: "rsel", "aria-current": r.id === selectedId ? "true" : null,
        "aria-label": `Receipt ${r.id}: ${revealHidden(row.fields.seller_name ?? "no QR data")}, ${r.excluded ? "excluded" : row.verdict}, claimed ${r.claimed || "no amount"} SAR`,
        onclick: () => {
          select(r.id);
          // On a phone the receipt view is below the list: bring it up.
          if (window.matchMedia?.("(max-width: 760px)").matches) $("focus").scrollIntoView?.({ block: "start", behavior: reduceMotion() ? "auto" : "smooth" });
        },
      },
      src ? el("img", { class: `thumb${row.verdict === "Unreadable" ? " blur" : ""}`, src, alt: "", width: 30, height: 40 }) : el("span", { class: "thumb thumb-empty", "aria-hidden": "true" }),
      el("span", { class: "rt" },
        // The fictional samples all end in "(demo)"; the claim header says so once (chip), the paper keeps it.
        el("bdi", { class: "s", title: revealHidden(row.fields.seller_name ?? ""), text: revealHidden(row.fields.seller_name ?? "No QR found").replace(/\s*\(demo\)\s*$/i, "") }),
        el("span", { class: "f", dir: "auto", text: findingLine(r, row, summary) })),
      el("span", { class: "ramt" },
        el("span", { class: `a${r.excluded ? " x" : ""}`, text: r.claimed || "—" }),
        stamp(row.verdict, r.excluded))));
    list.append(li);
    if (touched === r.id) setTimeout(() => ring(r.id), 0);
  });
  renderSummary(rows);
  renderFocus(state, rows, locked);
  renderFinal(touched === "final");
  setTimeout(() => {
    const active = document.activeElement;
    if ((!active || active === document.body) && lastFocusId && $(lastFocusId)) $(lastFocusId).focus();
  }, 0);
}

const focus = new ReceiptFocus($("focus"), {
  setClaimed: (id, input) => {
    // QA-12: re-render after the browser has moved focus (Tab), then restore that focus.
    const value = input.value;
    setTimeout(() => {
      const res = page.setClaimed(id, value);
      if (res.ok) {
        if (amountError !== null) say("");
        amountError = null;
        return;
      }
      // R2-03: a refused amount is not kept in the field; the claim keeps its value.
      const r = page.receipts.find((x) => x.id === id);
      amountError = id;
      input.value = r?.claimed ?? "";
      input.setAttribute("aria-invalid", "true");
      say(`Receipt ${id}: "${value.slice(0, 20)}" is not an amount. ${res.reason} Kept ${r?.claimed || "no amount"}.`);
    }, 0);
  },
  setCategory: (id, category) => {
    const res = page.setCategory({ id, category });
    if (!res.ok) say(res.reason);
  },
  exclude: (id, reason) => {
    const res = page.exclude({ id, reason });
    if (!res.ok) {
      say(res.reason);
      return false;
    }
    lastFocusId = `include-${id}`;
    say(`Receipt ${id} excluded.`);
    return true;
  },
  include: (id) => {
    const res = page.include(id);
    if (res.ok) {
      lastFocusId = `exclude-${id}`;
      say(`Receipt ${id} is back in the claim.`);
    }
  },
  rerender: () => render(),
});
$("focus-prev").addEventListener("click", () => step(-1));
$("focus-next").addEventListener("click", () => step(1));
function step(delta) {
  const i = page.receipts.findIndex((r) => r.id === selectedId);
  const next = page.receipts[i + delta];
  if (next) {
    select(next.id);
    lastFocusId = null;
    $(delta < 0 ? "focus-prev" : "focus-next").focus();
  }
}

function renderFocus(state, rows, locked) {
  const i = page.receipts.findIndex((r) => r.id === selectedId);
  if (i < 0) {
    focus.render(null);
    return;
  }
  focus.render({
    receipt: page.receipts[i], row: rows[i], summary: state.receipts[i], index: i, count: page.receipts.length,
    thumb: thumbs.get(selectedId), policy: page.policy, peer: DeskUI.peerNoteFor(selectedId), mock: DeskUI.mock, locked,
  });
}

function renderSummary(rows) {
  // The tally counts the receipts in the claim; excluded ones are counted apart (grey).
  const counts = Object.fromEntries(VERDICTS.map((v) => [v, 0]));
  let excluded = 0;
  rows.forEach((row, i) => { if (page.receipts[i].excluded) excluded += 1; else counts[row.verdict] += 1; });
  const total = (rows.length - excluded) || 1;
  const box = $("summary-counts");
  clear(box);
  for (const v of VERDICTS) {
    box.append(el("span", { class: `count c-${v.toLowerCase()}` }, el("i", { class: "dot", "aria-hidden": "true" }), `${v} `, el("b", { text: String(counts[v]) })));
  }
  if (excluded) box.append(el("span", { class: "count c-excluded" }, `Excluded `, el("b", { text: String(excluded) })));
  const tally = $("tally");
  clear(tally);
  tally.setAttribute("aria-label", `${VERDICTS.map((v) => `${counts[v]} ${v.toLowerCase()}`).join(", ")}${excluded ? `; ${excluded} excluded` : ""}`);
  for (const v of VERDICTS) {
    if (counts[v]) tally.append(el("span", { class: `seg seg-${v.toLowerCase()}`, style: `flex:${counts[v] / total}` }));
  }
  const t = page.totals();
  const totals = $("totals");
  clear(totals);
  const amount = el("b", { class: "num", text: t.included_total_sar });
  append(totals, amount,
    el("span", { text: ` SAR included · ${t.excluded} excluded` }),
    problemsLine(rows, t),
    el("span", { class: "claim-date", text: `Claim date ${claimDateText()}` }));
  countUp(amount, shownTotal, t.includedHalalas);
  shownTotal = t.includedHalalas;
  $("finalize").disabled = !rows.length;
}

/**
 * Problems still in the claim: red while it can change, amber once final (UI-REVIEW-SPLUS-R1
 * item 4 fallback): the claim went to the bookkeeper with these flagged.
 */
function problemsLine(rows, t) {
  if (!t.problems_included) return null;
  if (!page.final) return el("span", { class: "problems", text: `${t.problems_included} with problems still included` });
  const ids = page.receipts.filter((r, i) => !r.excluded && ["Fail", "Unreadable"].includes(rows[i].verdict)).map((r) => r.id);
  return el("span", { class: "flagged", text: `Finalised with ${plural(ids.length, "flagged receipt")} (${ids.join(", ")}) for the bookkeeper` });
}

/** §3.4: the total counts up over 250 ms when it changes. */
function countUp(node, from, to) {
  if (from === null || from === to || reduceMotion()) return;
  const start = performance.now();
  const frame = (now) => {
    const k = Math.min(1, (now - start) / 250);
    if (!node.isConnected) return;
    node.textContent = ((from + (to - from) * k) / 100).toFixed(2);
    if (k < 1) requestAnimationFrame(frame);
    else node.textContent = (to / 100).toFixed(2);
  };
  requestAnimationFrame(frame);
}

/** R2-04: the date policy ages are measured on. */
function claimDateText() {
  const opts = { day: "numeric", month: "short", year: "numeric" };
  if (page.claimDate !== null) return `${new Date(page.claimDate).toLocaleDateString("en-GB", { ...opts, timeZone: "UTC" })} · fictional sample receipts`;
  return `${new Date(page.referenceTime()).toLocaleDateString("en-GB", opts)} (today)`;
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
    if (res.ok) {
      page.touch("final");
      // R2-02: the Finalise button is gone; put focus on the result's first action.
      setTimeout(() => $("download-csv")?.focus(), 0);
    }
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
  csvUrl = URL.createObjectURL(new Blob(["﻿", page.final.csv], { type: "text/csv;charset=utf-8" }));
  const box = el("div", { class: `final-box${touched && !reduceMotion() ? " drop-in" : ""}`, id: "final-box" },
    el("div", { class: "final-stamp" }, el("span", { class: "stamp-label", text: "Final" }), el("span", { class: "stamp-ref", text: page.final.reference })),
    el("p", { class: "small", text: `${plural(page.final.totals.included, "receipt")} included (${page.final.totals.included_total_sar} SAR), ${page.final.totals.excluded} excluded. Finalised ${page.final.finalizedAt.replace("T", " ").slice(0, 16)} UTC.` }),
    el("details", { class: "small sha" }, el("summary", { text: "SHA-256 of the CSV rows" }), el("p", { class: "mono", text: page.final.rowsSha256 })),
    el("div", { class: "row no-print" },
      el("a", { class: "btn fin", id: "download-csv", href: csvUrl, download: `${page.final.reference}.csv`, text: "Download CSV" }),
      el("button", { type: "button", class: "btn", onclick: () => window.print(), text: "Print summary" })));
  area.append(box);
  if (touched) {
    box.scrollIntoView?.({ block: "nearest" });
    say(`Claim ${page.final.reference} is final. Download the CSV, or print the summary.`);
  }
}

function start() {
  $("lib-version").textContent = LIB_VERSION;
  $("disclaimer").textContent = DISCLAIMER;
  page.partnerPage = $("checker-link").href;
  page.onChange(render);
  PolicyStore.load().then(() => render());
  $("load-samples").addEventListener("click", () => { chooseOwnClaim(false); loadSamples(); });
  $("use-own").addEventListener("click", async () => {
    // The sample pack goes without a question; your own receipts or a final claim are confirmed first.
    if ((DeskUI.hasOwnReceipts() || page.final) && !(await confirmDiscard())) {
      say("Kept the current claim.");
      return;
    }
    chooseOwnClaim(true);
    rememberSamples(false);
    forgetThumbs();
    selectedId = null;
    page.reset({ discardFinal: true });
    DeskUI.onReset?.();
    say("Your own claim: add receipt photos with + Photos, or drop them on this panel. They are read in this tab and never uploaded.");
    $("claim").scrollIntoView?.({ block: "start", behavior: reduceMotion() ? "auto" : "smooth" });
    setTimeout(() => $("add-photos").focus({ preventScroll: true }), 0);
  });
  $("new-claim").addEventListener("click", async () => {
    if (!(await confirmDiscard())) {
      say("Kept the current claim.");
      return;
    }
    chooseOwnClaim(true);
    rememberSamples(false);
    forgetThumbs();
    page.reset({ discardFinal: true });
    DeskUI.onReset?.();
    say("New claim started.");
  });
  $("finalize").addEventListener("click", finalizeFromButton);
  $("files").addEventListener("change", (e) => {
    chooseOwnClaim(true);
    rememberSamples(false);
    addFiles([...e.target.files].map((f) => ({ file: f.name, blob: f })));
    e.target.value = "";
  });
  // The whole claim panel accepts dropped photos.
  const card = $("claim");
  card.addEventListener("dragover", (e) => { e.preventDefault(); card.classList.add("over"); });
  card.addEventListener("dragleave", (e) => { if (!card.contains(e.relatedTarget)) card.classList.remove("over"); });
  card.addEventListener("drop", (e) => {
    e.preventDefault();
    card.classList.remove("over");
    chooseOwnClaim(true);
    rememberSamples(false);
    addFiles([...(e.dataTransfer?.files || [])].map((f) => ({ file: f.name, blob: f })));
  });
  const sync = () => page.setClaimant($("claimant-name").value, $("employee-id").value);
  $("claimant-name").addEventListener("input", sync);
  $("employee-id").addEventListener("input", sync);
  render();
  // Item 5: no empty first screen. The sample pack (fictional, fixed claim date, no AI) is
  // pre-loaded with receipt 3 open, unless the visitor chose their own claim in this tab.
  const again = samplesLoaded();
  if (!ownClaimChosen()) {
    loadSamples({ confirm: false }).then((ok) => {
      if (!ok) return;
      select(3);
      say(again
        ? "Sample receipts loaded again after the page restarted (claimed-amount edits are not kept)."
        : "Six fictional sample receipts, checked by code in this tab. Press Play, or use your own receipts.");
    });
  }
}

start();
