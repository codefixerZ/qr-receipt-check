// Small RGBA image operations for the SP-3 decode spike: rotate, blur, shear, scale,
// noise, fade (thermal paper) and JPEG round trips. Dev and test only.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { PNG } = require("pngjs");
const jpeg = require("jpeg-js");

/** Read a PNG file into {data: Uint8ClampedArray, width, height}. */
export function readPng(file) {
  const png = PNG.sync.read(readFileSync(file));
  return { data: new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.length), width: png.width, height: png.height };
}

/** Encode to PNG bytes. */
export function toPng(img) {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data);
  return PNG.sync.write(png);
}

function sample(img, x, y, bg) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const fx = x - x0, fy = y - y0;
  const out = [0, 0, 0];
  const px = (xx, yy, c) => (xx < 0 || yy < 0 || xx >= img.width || yy >= img.height ? bg[c] : img.data[(yy * img.width + xx) * 4 + c]);
  for (let c = 0; c < 3; c++) {
    const a = px(x0, y0, c) * (1 - fx) + px(x0 + 1, y0, c) * fx;
    const b = px(x0, y0 + 1, c) * (1 - fx) + px(x0 + 1, y0 + 1, c) * fx;
    out[c] = a * (1 - fy) + b * fy;
  }
  return out;
}

/** Map every output pixel back through inverse(x, y) -> [sx, sy] with bilinear sampling. */
function warp(img, width, height, inverse, bg = [200, 190, 175]) {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [sx, sy] = inverse(x, y);
      const [r, g, b] = sample(img, sx, sy, bg);
      const o = (y * width + x) * 4;
      out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = 255;
    }
  }
  return { data: out, width, height };
}

/** Rotate by degrees around the centre, growing the canvas to fit. */
export function rotate(img, degrees) {
  const t = (degrees * Math.PI) / 180;
  const cos = Math.cos(t), sin = Math.sin(t);
  const w = Math.ceil(Math.abs(img.width * cos) + Math.abs(img.height * sin));
  const h = Math.ceil(Math.abs(img.width * sin) + Math.abs(img.height * cos));
  const cx = img.width / 2, cy = img.height / 2, ox = w / 2, oy = h / 2;
  return warp(img, w, h, (x, y) => {
    const dx = x - ox, dy = y - oy;
    return [cos * dx + sin * dy + cx, -sin * dx + cos * dy + cy];
  });
}

/** Keystone-like perspective: the top edge is narrowed by `amount` (0..0.5) of the width. */
export function keystone(img, amount) {
  const w = img.width, h = img.height;
  return warp(img, w, h, (x, y) => {
    const shrink = amount * (1 - y / h);
    const left = (w * shrink) / 2;
    const span = w * (1 - shrink);
    return [((x - left) / span) * w, y];
  });
}

/** Scale by a factor with bilinear sampling (a phone photo at another resolution). */
export function scale(img, factor) {
  const w = Math.max(1, Math.round(img.width * factor));
  const h = Math.max(1, Math.round(img.height * factor));
  return warp(img, w, h, (x, y) => [x / factor, y / factor]);
}

/** Box blur, `passes` times (3 passes approximate a Gaussian of that radius). */
export function blur(img, radius, passes = 3) {
  let cur = img;
  for (let p = 0; p < passes; p++) {
    for (const horizontal of [true, false]) {
      const out = new Uint8ClampedArray(cur.data.length);
      const { width, height, data } = cur;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let r = 0, g = 0, b = 0, n = 0;
          for (let k = -radius; k <= radius; k++) {
            const xx = horizontal ? x + k : x;
            const yy = horizontal ? y : y + k;
            if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
            const i = (yy * width + xx) * 4;
            r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
          }
          const o = (y * width + x) * 4;
          out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
        }
      }
      cur = { data: out, width, height };
    }
  }
  return cur;
}

/** Thermal-paper fade: squeeze contrast towards a light grey. strength 0..1. */
export function fade(img, strength) {
  const out = new Uint8ClampedArray(img.data.length);
  for (let i = 0; i < img.data.length; i += 4) {
    for (let c = 0; c < 3; c++) out[i + c] = img.data[i + c] + (225 - img.data[i + c]) * strength;
    out[i + 3] = 255;
  }
  return { data: out, width: img.width, height: img.height };
}

/** Deterministic pseudo-random noise of +-amplitude. */
export function noise(img, amplitude, seed = 1) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const out = new Uint8ClampedArray(img.data.length);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = rnd() * amplitude;
    for (let c = 0; c < 3; c++) out[i + c] = img.data[i + c] + n;
    out[i + 3] = 255;
  }
  return { data: out, width: img.width, height: img.height };
}

/** Uneven lighting: darken from left to right by up to `amount` (0..1). */
export function shadow(img, amount) {
  const out = new Uint8ClampedArray(img.data.length);
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const i = (y * img.width + x) * 4;
      const k = 1 - amount * (x / img.width);
      for (let c = 0; c < 3; c++) out[i + c] = img.data[i + c] * k;
      out[i + 3] = 255;
    }
  }
  return { data: out, width: img.width, height: img.height };
}

/** JPEG encode at `quality`, then decode again. Returns the image and the JPEG bytes. */
export function jpegRoundTrip(img, quality) {
  const encoded = jpeg.encode({ data: Buffer.from(img.data), width: img.width, height: img.height }, quality);
  const decoded = jpeg.decode(encoded.data, { useTArray: true, formatAsRGBA: true });
  return { img: { data: new Uint8ClampedArray(decoded.data), width: decoded.width, height: decoded.height }, bytes: encoded.data };
}
