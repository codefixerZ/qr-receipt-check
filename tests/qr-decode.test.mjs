// SP-3 / AC-02 / AC-04: QR decode from receipt images with the same strategy the browser
// runs (shared/qr-decode.js + vendored jsQR), on the sample receipts and on photo-like
// variants: rotated, blurred, keystoned, faded, noisy, shadowed, scaled and JPEG-compressed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { decodeFromRgba, NO_QR } from "../shared/qr-decode.js";
import { checkInvoiceQr } from "../shared/qrcheck-lib.js";
import { SAMPLE_RECEIPTS, samplePayload, NOW } from "../shared/fixtures.mjs";
import { readPng, rotate, blur, keystone, fade, noise, shadow, scale, jpegRoundTrip } from "../tools/image-ops.mjs";

const require = createRequire(import.meta.url);
// The exact file the sites serve.
const jsQR = require("../site-claims/vendor/jsQR.js");
const SAMPLES = new URL("../site-claims/samples/", import.meta.url);

function decode(img) {
  return decodeFromRgba(jsQR, img.data, img.width, img.height);
}

test("vendored jsQR is the npm jsqr 1.4.0 build, Apache-2.0 licence shipped next to it", () => {
  const vendored = readFileSync(new URL("../site-claims/vendor/jsQR.js", import.meta.url));
  assert.ok(vendored.equals(readFileSync(new URL("../tools/node_modules/jsqr/dist/jsQR.js", import.meta.url))));
  assert.match(readFileSync(new URL("../site-claims/vendor/jsQR-LICENSE.txt", import.meta.url), "utf8"), /Apache License/);
  assert.match(readFileSync(new URL("../site-checker/vendor/jsQR-LICENSE.txt", import.meta.url), "utf8"), /Apache License/);
});

for (let i = 0; i < SAMPLE_RECEIPTS.length; i++) {
  const r = SAMPLE_RECEIPTS[i];
  test(`AC-02 sample ${r.file} decodes to its payload (or none for the smudged one)`, () => {
    const res = decode(readPng(new URL(r.file, SAMPLES)));
    const expected = samplePayload(i);
    if (expected === null) {
      assert.equal(res.ok, false);
      assert.equal(res.reason, NO_QR);
    } else {
      assert.equal(res.ok, true, res.reason);
      assert.equal(res.text, expected);
      // AC-02: the image gives the same result as pasting its payload.
      assert.deepEqual(checkInvoiceQr(res.text, { now: NOW }), checkInvoiceQr(expected, { now: NOW }));
    }
  });
}

test("AC-04: an image with no QR gives 'No QR code found' and does not throw", () => {
  const blank = { data: new Uint8ClampedArray(400 * 300 * 4).fill(255), width: 400, height: 300 };
  assert.deepEqual(decode(blank), { ok: false, reason: NO_QR });
  const tiny = { data: new Uint8ClampedArray(4).fill(0), width: 1, height: 1 };
  assert.equal(decode(tiny).ok, false);
});

// A phone photo of a receipt is larger than our 400x640 render: scale it 2.5x first
// (1000x1600, about 1.6 MP), then degrade it.
const VARIANTS = [
  ["rotate 7 deg", (im) => rotate(im, 7)],
  ["rotate 25 deg", (im) => rotate(im, 25)],
  ["rotate 90 deg", (im) => rotate(im, 90)],
  ["rotate 180 deg", (im) => rotate(im, 180)],
  ["blur r=2", (im) => blur(im, 2)],
  ["blur r=4", (im) => blur(im, 4)],
  ["keystone 15%", (im) => keystone(im, 0.15)],
  ["thermal fade 60%", (im) => fade(im, 0.6)],
  ["noise +-40", (im) => noise(im, 40, 7)],
  ["shadow 60%", (im) => shadow(im, 0.6)],
  ["JPEG q=25", (im) => jpegRoundTrip(im, 25).img],
  ["rotate 12 + blur r=2 + JPEG q=40", (im) => jpegRoundTrip(blur(rotate(im, 12), 2), 40).img],
  ["fade 50% + noise +-25 + JPEG q=50", (im) => jpegRoundTrip(noise(fade(im, 0.5), 25, 3), 50).img],
  ["small photo 0.6x + blur r=1", (im) => blur(scale(im, 0.24), 1)],
];
// Beyond what we promise: recorded, not required.
const STRESS = [
  ["blur r=8", (im) => blur(im, 8)],
  ["thermal fade 85%", (im) => fade(im, 0.85)],
  ["keystone 40%", (im) => keystone(im, 0.4)],
  ["tiny photo 0.3x", (im) => scale(im, 0.12)],
];

test("SP-3: photo-like variants of every readable sample decode (pass criterion >= 90%)", (t) => {
  const rows = [];
  let ok = 0;
  let total = 0;
  for (let i = 0; i < SAMPLE_RECEIPTS.length; i++) {
    const expected = samplePayload(i);
    if (!expected || SAMPLE_RECEIPTS[i].duplicateOf) continue;
    const photo = scale(readPng(new URL(SAMPLE_RECEIPTS[i].file, SAMPLES)), 2.5);
    for (const [name, fn] of VARIANTS) {
      const res = decode(fn(photo));
      const good = res.ok && res.text === expected;
      total++;
      if (good) ok++;
      rows.push(`${SAMPLE_RECEIPTS[i].file} | ${name} | ${good ? `decoded (attempt 1/${res.attempt})` : "NOT decoded"}`);
    }
  }
  for (const r of rows) t.diagnostic(r);
  t.diagnostic(`SP-3 result: ${ok}/${total} = ${((100 * ok) / total).toFixed(1)}%`);
  assert.ok(ok / total >= 0.9, `${ok}/${total} decoded`);
});

test("SP-3 stress set (recorded only, no pass criterion)", (t) => {
  const photo = scale(readPng(new URL(SAMPLE_RECEIPTS[0].file, SAMPLES)), 2.5);
  for (const [name, fn] of STRESS) {
    const res = decode(fn(photo));
    t.diagnostic(`stress | ${name} | ${res.ok ? "decoded" : "NOT decoded"}`);
  }
});

test("NF-15: decoding one ~2 MP photo takes under 1 s (Node, this machine)", (t) => {
  const photo = jpegRoundTrip(rotate(scale(readPng(new URL(SAMPLE_RECEIPTS[0].file, SAMPLES)), 3), 8), 60).img;
  const started = performance.now();
  const res = decode(photo);
  const ms = performance.now() - started;
  t.diagnostic(`${photo.width}x${photo.height} (${((photo.width * photo.height) / 1e6).toFixed(1)} MP) decoded=${res.ok} in ${ms.toFixed(0)} ms`);
  assert.ok(res.ok);
  assert.ok(ms < 1000, `${ms} ms`);
});
