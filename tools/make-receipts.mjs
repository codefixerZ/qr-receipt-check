// Make the six fictional Claim Desk sample receipts (site-claims/samples/*.png) and a
// manifest of them (site-claims/samples/samples.json), by rendering each receipt as HTML
// with an SVG QR code and taking a headless Chrome screenshot. Dev-only; needs Chrome.
//
//   node tools/make-receipts.mjs [--chrome "/path/to/chrome"]
import { mkdirSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { SAMPLE_RECEIPTS, samplePayload } from "../shared/fixtures.mjs";

const require = createRequire(import.meta.url);
const QRCode = require("qrcode");
const APP = fileURLToPath(new URL("../", import.meta.url));
const OUT = path.join(APP, "site-claims", "samples");
const argChrome = process.argv.indexOf("--chrome");
const CHROME = argChrome > 0 ? process.argv[argChrome + 1] : "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

async function receiptHtml(r, index) {
  const src = r.duplicateOf ? SAMPLE_RECEIPTS[r.duplicateOf - 1] : r;
  const payload = samplePayload(index);
  const qr = payload
    ? await QRCode.toString(payload, { type: "svg", errorCorrectionLevel: "M", margin: 2, width: 220 })
    : `<div class="smudge" aria-hidden="true"></div>`;
  const rows = (src.lines || []).map(([d, a]) => `<tr><td dir="auto">${esc(d)}</td><td class="n">${esc(a)}</td></tr>`).join("");
  const total = src.total ?? "57.50";
  const vat = src.vat ?? "7.50";
  const ts = src.ts ?? "2026-11-25T09:12:00Z";
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  body{margin:0;background:#e9e4da;font:15px/1.35 "Courier New",monospace;color:#222}
  .r{width:340px;margin:18px 0 0 10px;background:#fffdf7;padding:18px 20px;box-shadow:0 1px 4px #0003}
  h1{font-size:17px;text-align:center;margin:0 0 4px} .c{text-align:center;font-size:13px}
  table{width:100%;border-collapse:collapse;margin:10px 0} td{padding:2px 0} .n{text-align:right}
  .t td{border-top:1px dashed #777;font-weight:bold} .qr{display:flex;justify-content:center;margin-top:10px}
  .smudge{width:220px;height:220px;background:radial-gradient(circle at 40% 45%,#555 0,#888 35%,#bbb 60%,#fffdf7 72%)}
  .demo{font-size:11px;text-align:center;color:#555;margin-top:8px}
  </style></head><body><div class="r">
  <h1 dir="auto">${esc(src.seller.name)}</h1>
  <div class="c">VAT No. ${esc(src.seller.vat)}</div>
  <div class="c">Simplified tax invoice · ${esc(ts)}</div>
  <table>${rows}<tr class="t"><td>Total incl. VAT</td><td class="n">${esc(total)} SAR</td></tr>
  <tr><td>VAT</td><td class="n">${esc(vat)} SAR</td></tr></table>
  <div class="qr">${qr}</div>
  <div class="demo">Fictional demo receipt ${index + 1}. Not a real invoice.</div>
  </div></body></html>`;
}

mkdirSync(OUT, { recursive: true });
const work = mkdtempSync(path.join(tmpdir(), "receipts-"));
const manifest = [];
try {
  for (let i = 0; i < SAMPLE_RECEIPTS.length; i++) {
    const r = SAMPLE_RECEIPTS[i];
    const htmlFile = path.join(work, `r${i + 1}.html`);
    writeFileSync(htmlFile, await receiptHtml(r, i));
    const png = path.join(OUT, r.file);
    const run = spawnSync(CHROME, [
      "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
      `--user-data-dir=${path.join(work, "profile")}`, "--window-size=400,640", `--screenshot=${png}`, `file://${htmlFile}`,
    ], { encoding: "utf8", timeout: 60000 });
    if (run.status !== 0) throw new Error(`Chrome failed for ${r.file}: ${run.stderr}`);
    manifest.push({ file: r.file, label: r.label, claimed: r.claimed, category: r.category, expect: r.expect, note: r.note || "" });
    console.log(`wrote ${png}`);
  }
  writeFileSync(path.join(OUT, "samples.json"), JSON.stringify({ version: 1, claim_date: "2026-11-30", claim_date_note: "The sample claim is dated 30 Nov 2026. Policy ages (P3) are measured on the claim date, so this scenario gives the same answer whenever it is opened.", receipts: manifest }, null, 2) + "\n");
} finally {
  rmSync(work, { recursive: true, force: true });
}
