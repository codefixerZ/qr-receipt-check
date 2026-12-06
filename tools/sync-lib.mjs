// Copy the shared files and the vendored jsQR into both sites.
//   node tools/sync-lib.mjs          copy
//   node tools/sync-lib.mjs --check  only verify that every copy is identical (CI)
import { copyFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
const APP = new URL("../", import.meta.url);
const check = process.argv.includes("--check");
const FILES = [
  ["shared/qrcheck-lib.js", "js/qrcheck-lib.js"],
  ["shared/qr-decode.js", "js/qr-decode.js"],
  ["shared/render.js", "js/render.js"],
  ["shared/selftest.js", "js/selftest.js"],
  ["shared/conformance.js", "js/conformance.js"],
  ["shared/assistant-mount.js", "js/assistant-mount.js"],
  ["shared/model-fallback.js", "js/model-fallback.js"],
  ["shared/demo-model.js", "js/demo-model.js"],
  ["shared/site.css", "css/site.css"],
  ["tools/node_modules/jsqr/dist/jsQR.js", "vendor/jsQR.js"],
  ["tools/node_modules/jsqr/LICENSE", "vendor/jsQR-LICENSE.txt"],
  ["LICENSE", "LICENSE.txt"],
  ["THIRD-PARTY-NOTICES.md", "THIRD-PARTY-NOTICES.md"],
];
let bad = 0;
for (const site of ["site-checker", "site-claims"]) {
  for (const [from, to] of FILES) {
    const src = new URL(from, APP);
    const dst = new URL(`${site}/${to}`, APP);
    if (check) {
      if (!existsSync(src)) continue; // jsqr only after `npm ci` in tools/
      if (!existsSync(dst) || !readFileSync(src).equals(readFileSync(dst))) {
        console.error(`out of sync: ${site}/${to} (run node tools/sync-lib.mjs)`);
        bad++;
      }
      continue;
    }
    mkdirSync(new URL(".", dst), { recursive: true });
    copyFileSync(src, dst);
  }
  if (!check) console.log(`synced ${site}`);
}
if (check) {
  if (bad) process.exit(1);
  console.log("All shared copies are in sync.");
}
