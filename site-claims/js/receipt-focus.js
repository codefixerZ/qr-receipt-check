// Receipt focus (UI-REVIEW-2 problem 4): the selected receipt on paper, drawn from the QR
// fields this tab decoded, with numbered marks on the lines that matter and matching notes
// that say who said it (code in this tab, the policy, or the other site's agent). The
// claimed amount, category and exclusion are edited here, so the ledger needs no wide table.
import { el, clear, verdictBadge } from "./render.js";
import { LIB_VERSION, revealHidden, CHECK_CATALOGUE } from "./qrcheck-lib.js";
import { CATEGORIES } from "./desk-page.js";

/** Short findings (UI-DESIGN A.9): each keeps its check ID and the key fact. */
export function shortFinding(check, row) {
  switch (check.id) {
    case "C01": return row.verdict === "Unreadable" && /QR code/.test(check.message) ? "No QR code found" : "QR text is not base64";
    case "C02": return "QR data is cut off or malformed";
    case "C03": return "Required QR fields missing or out of order";
    case "C04": return check.status === "warning" ? "Hidden characters in seller name" : "Seller name unreadable";
    case "C05": return "VAT number format";
    case "C06": return check.status === "warning" ? "Timestamp format or date" : "Timestamp invalid or in the future";
    case "C07": return "Total or VAT not a valid amount";
    case "C08": return "VAT not 15/115";
    case "C11": {
      // qrcheck-lib checkBatch: a missing amount is a C11 warning ("No claimed amount entered yet.").
      if (/^No claimed amount/.test(check.message)) return "No claimed amount yet";
      if (/not an amount/.test(check.message)) return "Claimed amount is not a valid amount";
      if (/no valid total/.test(check.message)) return "No QR total to compare with";
      const m = /Claimed ([\d.]+) SAR, but the QR total is ([\d.]+)/.exec(check.message);
      return m ? `Claimed ${m[1]} ≠ QR ${m[2]}` : "Claimed amount ≠ QR total";
    }
    case "C12": return check.message.replace(/\.$/, "");
    default: return CHECK_CATALOGUE[check.id]?.title || check.message;
  }
}

/** Short policy text for a flag. */
export function policyShort(flag, receipt, policy) {
  if (flag.rule === "P1") return "Fail or unreadable can't be claimed";
  if (flag.rule === "P2") {
    const cap = policy?.rules?.P2?.caps_sar?.[receipt.category];
    return `Over the ${receipt.category.replace("_", " ")} cap${cap !== undefined ? ` (${cap.toFixed(2)})` : ""}`;
  }
  if (flag.rule === "P3") return "Older than 90 days";
  return flag.message;
}

/** Which paper line a check belongs to. */
const LINE_OF = { C01: "qr", C02: "qr", C03: "qr", C12: "qr", C04: "seller", C05: "vatno", C06: "time", C07: "total", C11: "claimed", C08: "vat" };
const PROBLEM = new Set(["fail", "warning"]);

/** A compact name for a run of passing checks: "C01–C07" or "C01, C03". */
export function checkRange(ids) {
  const nums = ids.map((id) => Number(id.slice(1))).sort((a, b) => a - b);
  if (!nums.length) return "";
  const consecutive = nums.every((n, i) => i === 0 || n === nums[i - 1] + 1);
  const name = (n) => `C${String(n).padStart(2, "0")}`;
  return consecutive && nums.length > 2 ? `${name(nums[0])}–${name(nums.at(-1))}` : nums.map(name).join(", ");
}

/**
 * The numbered notes for one receipt, in paper order. Pure data (tests check it).
 *
 * :param input: {receipt, row, summary, policy, peer: {state, text} | null, mock}.
 * :return: [{n, tone, line, title, body, who}].
 */
export function notesFor({ receipt, row, summary, policy = null, peer = null, mock = false }) {
  const notes = [];
  const order = ["seller", "vatno", "time", "total", "claimed", "vat", "qr"];
  const problems = row.checks.filter((c) => PROBLEM.has(c.status));
  problems.sort((a, b) => order.indexOf(LINE_OF[a.id] || "qr") - order.indexOf(LINE_OF[b.id] || "qr"));
  for (const c of problems) {
    notes.push({
      tone: c.status === "fail" ? "fail" : "warn", line: LINE_OF[c.id] || "qr",
      title: `${c.id} · ${shortFinding(c, row)}`, body: c.message,
      who: `Check by code · qrcheck-lib v${LIB_VERSION}, the same library QR Receipt Check publishes`,
    });
  }
  if (peer) {
    const line = problems.find((c) => c.id === "C08") ? "vat" : problems[0] ? LINE_OF[problems[0].id] || "qr" : "qr";
    const text = String(peer.text || "").replace(/\n*\(Demo:[^)]*\)\s*$/, "").replace(/^QR Receipt Check answered:\s*/, "").trim();
    const states = {
      pending: ["QR Receipt Check · waiting for your OK", "Nothing has been sent yet. Allow or decline at the gate in the Agent relay."],
      answered: ["QR Receipt Check's agent", text.length > 200 ? `“${text.slice(0, 199)}…”` : `“${text}”`],
      declined: ["QR Receipt Check · not asked", "You declined, so the other site received nothing. The check by code above still stands."],
      error: ["QR Receipt Check · no answer", text || "The other site's agent did not answer. Nothing was retried."],
    };
    const [title, body] = states[peer.state] || states.error;
    notes.push({
      tone: peer.state === "answered" ? "peer" : peer.state === "pending" ? "gate" : "muted", line, title, body,
      who: peer.state === "answered" ? peerWho(peer.grant, mock) : "Agent relay",
    });
  }
  for (const f of summary?.policy_flags || []) {
    if (f.rule === "P1") continue; // the verdict already says it
    notes.push({ tone: "policy", line: f.rule === "P2" ? "total" : "time", title: `${f.rule} · ${policyShort(f, receipt, policy)}`, body: f.message, who: "Claim Desk policy (expense-policy.json), checked by code" });
  }
  if (receipt.excluded) {
    notes.push({ tone: "muted", line: "claimed", title: "Excluded by you", body: `“${revealHidden(receipt.excludeReason)}”. Not in the total; it stays in the CSV.`, who: "Your choice on this page" });
  }
  const passing = row.checks.filter((c) => c.status === "pass" && !["C11", "C12"].includes(c.id)).map((c) => c.id);
  if (passing.length && row.verdict !== "Unreadable") {
    notes.push({ tone: "ok", line: "qr", title: `${checkRange(passing)} pass`, body: "The QR decodes; seller, VAT number, time and amounts are well-formed.", who: "Check by code · no AI" });
  }
  notes.sort((a, b) => order.indexOf(a.line) - order.indexOf(b.line));
  return notes.map((note, i) => ({ n: i + 1, ...note }));
}

/** Who said note 2, and on whose permission: a click now, or an "Always allow" chosen earlier (QA S-01). */
export function peerWho(grant, mock) {
  const when = grant === "standing" ? "under your earlier Always allow (until reload; no new click)" : "after your OK";
  return mock ? `Ran in your tab ${when} · the wording is scripted (demo), the check result is real` : `Ran in your tab, on your model, ${when}`;
}

/** The sentence under the verdict. */
export function verdictSentence(row, receipt, notes) {
  if (receipt.excluded) return "Excluded: not in the claim total.";
  const flags = notes.filter((n) => n.tone === "policy").length;
  if (row.verdict === "Pass") return flags ? `Passes the checks; ${flags} policy note${flags > 1 ? "s" : ""}.` : "Can be claimed.";
  if (row.verdict === "Warning") return `Can be claimed. ${notes.filter((n) => n.tone === "warn").length || 1} note for the bookkeeper.`;
  if (row.verdict === "Fail") return "Can't be claimed as it is (policy P1).";
  return "The QR can't be read. Retake the photo or paste the QR text on QR Receipt Check.";
}

export class ReceiptFocus {
  /**
   * :param panel: section#focus.
   * :param actions: {setClaimed(id, value), setCategory(id, c), exclude(id, reason), include(id),
   *   select(id), say(text)}.
   */
  constructor(panel, actions) {
    this.panel = panel;
    this.actions = actions;
    this.excluding = false;
    this.heading = panel.querySelector("#focus-h");
    this.meta = panel.querySelector("#focus-meta");
    this.edit = panel.querySelector("#focus-edit");
    this.stage = panel.querySelector("#focus-stage");
    this.prev = panel.querySelector("#focus-prev");
    this.next = panel.querySelector("#focus-next");
  }

  /**
   * Draw the receipt.
   *
   * :param view: {receipt, row, summary, index, count, thumb, policy, peer, mock, locked} or null.
   */
  render(view) {
    clear(this.stage);
    clear(this.edit);
    if (!view) {
      this.heading.textContent = "Receipt";
      this.meta.textContent = "";
      this.prev.hidden = this.next.hidden = true;
      this.edit.hidden = true;
      this.stage.append(el("div", { class: "receipt ghost-receipt", "aria-hidden": "true" }),
        el("p", { class: "stage-empty", text: "Load the sample receipts or add photos. Each receipt opens here with numbered notes: what the code found, and what the other site's agent said." }));
      return;
    }
    const { receipt: r, row, index, count, thumb, locked } = view;
    if (r.id !== this.lastId) this.excluding = false;
    this.lastId = r.id;
    this.heading.textContent = `Receipt ${r.id} of ${count}`;
    this.meta.textContent = `${r.file} · decoded in this tab`;
    this.meta.title = r.file;
    this.prev.hidden = this.next.hidden = false;
    this.prev.disabled = index === 0;
    this.next.disabled = index === count - 1;
    this.edit.hidden = false;
    this.renderEdit(r, locked);
    const notes = notesFor(view);
    const marks = new Map();
    for (const note of notes) if (!marks.has(note.line)) marks.set(note.line, note);
    const mark = (line) => {
      const note = marks.get(line);
      return note ? el("em", { class: `mk t-${note.tone}`, "aria-hidden": "true", text: String(note.n) }) : null;
    };
    const line = (key, left, right, cls = "") => el("div", { class: `row ${cls} ${marks.has(key) ? `hl t-${marks.get(key).tone}` : ""}`.trim() },
      el("span", { dir: "auto", text: left }), el("span", { text: right }), mark(key));
    const f = row.fields || {};
    const readable = row.verdict !== "Unreadable";
    const paper = el("div", { class: `receipt${r.excluded ? " is-excluded" : ""}`, "aria-label": readable ? `Receipt ${r.id}, ${revealHidden(f.seller_name ?? "")}, total ${f.total ?? "?"} SAR, VAT ${f.vat ?? "?"} SAR` : `Receipt ${r.id}, QR not readable` });
    if (readable) {
      paper.append(
        el("div", { class: `c t${marks.has("seller") ? ` hl t-${marks.get("seller").tone}` : ""}` }, el("bdi", { text: revealHidden(f.seller_name ?? "—") }), mark("seller")),
        line("vatno", "VAT No.", f.vat_number ?? "—", "c2"),
        line("time", "Time", (f.timestamp ?? "—").replace("T", " "), "c2"),
        el("hr"),
        line("total", "Total incl. VAT", `${f.total ?? "—"} SAR`, "tot"),
        line("vat", "VAT", `${f.vat ?? "—"} SAR`),
        line("claimed", "You claim", r.claimed ? `${r.claimed} SAR` : "—", "claim-line"));
    } else {
      paper.append(el("div", { class: "c t", text: "No QR code found" }), el("p", { class: "c2", text: "Nothing could be decoded from this photo." }));
    }
    const qr = el("div", { class: "qr-wrap" });
    if (thumb && r.qrBox) {
      const S = 116;
      const pad = 0.015;
      const x = Math.max(0, r.qrBox.x - pad);
      const y = Math.max(0, r.qrBox.y - pad);
      const w = Math.min(1 - x, r.qrBox.w + 2 * pad);
      const h = Math.min(1 - y, r.qrBox.h + 2 * pad);
      qr.append(el("div", { class: "qr-crop", role: "img", "aria-label": "The QR code as found in your photo", style: `background-image:url("${thumb}");background-size:${(S / w).toFixed(1)}px ${(S / h).toFixed(1)}px;background-position:-${((x * S) / w).toFixed(1)}px -${((y * S) / h).toFixed(1)}px` }));
    } else if (thumb) {
      qr.append(el("img", { class: `qr-photo${readable ? "" : " blur"}`, src: thumb, alt: "Your photo of this receipt" }));
    }
    qr.append(mark("qr"));
    paper.append(qr, el("div", { class: "fine", text: "Fields decoded from the QR in this tab. The photo is not uploaded." }));
    const list = el("ol", { class: "notes", "aria-label": `Notes on receipt ${r.id}` },
      ...notes.map((n) => el("li", { class: `note t-${n.tone}` },
        el("em", { class: `mk t-${n.tone}`, "aria-hidden": "true", text: String(n.n) }),
        el("div", {}, el("b", { dir: "auto", text: n.title }), el("span", { class: "body clamp", dir: "auto", text: n.body }), el("span", { class: "who", text: n.who })))));
    const strip = el("span", { class: "checks", role: "img", "aria-label": `Checks: ${row.checks.map((c) => `${c.id} ${c.status}`).join(", ")}` },
      ...row.checks.map((c) => el("span", { class: `s-${c.status}`, title: `${c.id} ${c.status}: ${c.message}`, text: c.id.slice(1) })));
    const bar = el("div", { class: `verdict-bar v-${row.verdict.toLowerCase()}` },
      el("span", { class: "big" }, verdictBadge(row.verdict)),
      el("span", { class: "sub", text: verdictSentence(row, r, notes) }), strip);
    this.stage.append(el("div", { class: "paper-col" }, paper), list, bar);
    // Long notes show 4 lines and a "more" button (the peer's quote is the usual one).
    requestAnimationFrame(() => {
      for (const body of list.querySelectorAll(".body.clamp")) {
        if (body.scrollHeight <= body.clientHeight + 1) continue;
        const more = el("button", { type: "button", class: "link-button more", "aria-expanded": "false", text: "more" });
        more.addEventListener("click", () => {
          const open = body.classList.toggle("clamp") === false;
          more.textContent = open ? "less" : "more";
          more.setAttribute("aria-expanded", String(open));
        });
        body.after(more);
      }
    });
  }

  renderEdit(r, locked) {
    const box = this.edit;
    if (locked) {
      box.append(el("span", { class: "ro", text: `Claimed ${r.claimed || "—"} SAR · ${r.category.replace("_", " ")}${r.excluded ? ` · excluded: ${revealHidden(r.excludeReason)}` : ""}` }),
        el("span", { class: "lock", text: "Final: read only" }));
      return;
    }
    const claimed = el("input", {
      id: `claimed-${r.id}`, type: "text", inputmode: "decimal", size: 7, value: r.claimed,
      "aria-label": `Claimed amount for receipt ${r.id}`,
      onchange: (e) => this.actions.setClaimed(r.id, e.target),
    });
    const category = el("select", {
      id: `category-${r.id}`, "aria-label": `Category of receipt ${r.id}`,
      onchange: (e) => this.actions.setCategory(r.id, e.target.value),
    }, ...CATEGORIES.map((c) => el("option", { value: c, selected: c === r.category, text: c.replace("_", " ") })));
    box.append(el("label", { class: "inline", for: `claimed-${r.id}`, text: "Claimed" }), claimed, el("span", { class: "unit", text: "SAR" }),
      el("label", { class: "inline", for: `category-${r.id}`, text: "Category" }), category);
    if (r.excluded) {
      box.append(el("span", { class: "excluded-reason", dir: "auto", title: revealHidden(r.excludeReason), text: `Excluded: ${revealHidden(r.excludeReason)}` }),
        el("button", { type: "button", class: "btn small", id: `include-${r.id}`, "aria-label": `Put back receipt ${r.id}`, onclick: () => this.actions.include(r.id), text: "Put back" }));
    } else if (this.excluding) {
      const reason = el("input", {
        id: `reason-${r.id}`, type: "text", maxlength: 200, placeholder: "e.g. personal meal", "aria-label": `Reason for excluding receipt ${r.id} (goes in the CSV)`,
        onkeydown: (e) => {
          if (e.key === "Enter") { e.preventDefault(); this.confirmExclude(r.id); }
          if (e.key === "Escape") { e.preventDefault(); this.cancelExclude(r.id); }
        },
      });
      box.append(el("div", { class: "exclude-form", role: "group", "aria-label": `Exclude receipt ${r.id}` },
        reason,
        el("button", { type: "button", class: "btn small danger", id: `exclude-confirm-${r.id}`, onclick: () => this.confirmExclude(r.id), text: "Exclude receipt" }),
        el("button", { type: "button", class: "btn small", id: `exclude-cancel-${r.id}`, onclick: () => this.cancelExclude(r.id), text: "Keep it" })));
      setTimeout(() => reason.focus(), 0);
    } else {
      box.append(el("button", { type: "button", class: "btn small", id: `exclude-${r.id}`, "aria-label": `Exclude receipt ${r.id}`, onclick: () => { this.excluding = true; this.actions.rerender(); }, text: "Exclude…" }));
    }
  }

  confirmExclude(id) {
    const value = document.getElementById(`reason-${id}`)?.value || "";
    if (this.actions.exclude(id, value)) this.excluding = false;
  }

  cancelExclude(id) {
    this.excluding = false;
    this.actions.rerender();
    setTimeout(() => document.getElementById(`exclude-${id}`)?.focus(), 0);
  }
}
