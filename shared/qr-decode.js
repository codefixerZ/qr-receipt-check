// qr-decode: find a QR code in a receipt image, in the page. Nothing is uploaded.
//
// Source of truth: agenticweb-app/shared/qr-decode.js (copied into each site's js/).
// Uses jsQR (Apache-2.0, vendored in vendor/jsQR.js). The decode strategy is in pure
// functions over RGBA pixels, so Node tests run exactly the strategy the browser runs.

/** Longest side, in pixels, of the first attempt. Bigger photos are scaled down first. */
export const MAX_SIDE = 1600;

/** Smallest side worth trying; below this a receipt QR has too few pixels per module. */
export const MIN_SIDE = 200;

export const NO_QR = "No QR code found in this image. Try a sharper photo, crop to the QR code, or paste the QR text instead.";
export const NOT_IMAGE = "This file is not an image we can read. Use a PNG or JPEG photo of the receipt.";

/**
 * Scale RGBA pixels down by an integer factor with a box filter. Averaging also removes
 * some noise and JPEG blockiness, which helps jsQR on photos.
 *
 * :param data: Uint8ClampedArray of RGBA pixels.
 * :param width: Width in pixels.
 * :param height: Height in pixels.
 * :param factor: Integer factor of 2 or more.
 * :return: {data, width, height}.
 */
export function boxDownscale(data, width, height, factor) {
  const w = Math.floor(width / factor);
  const h = Math.floor(height / factor);
  const out = new Uint8ClampedArray(w * h * 4);
  const n = factor * factor;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < factor; dy++) {
        let i = ((y * factor + dy) * width + x * factor) * 4;
        for (let dx = 0; dx < factor; dx++, i += 4) {
          r += data[i]; g += data[i + 1]; b += data[i + 2];
        }
      }
      const o = (y * w + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * Try to read a QR code from RGBA pixels: full size first, then scaled down by 2, 3 and 4
 * while the image stays at least MIN_SIDE pixels. jsQR tries normal and inverted images.
 *
 * :param jsQR: The jsQR function.
 * :param data: Uint8ClampedArray of RGBA pixels.
 * :param width: Width in pixels.
 * :param height: Height in pixels.
 * :return: {ok: true, text, attempt, box} or {ok: false, reason}. box is where the QR sits,
 *   as fractions of the image ({x, y, w, h}, 0..1), or null; the page uses it to show the QR.
 */
export function decodeFromRgba(jsQR, data, width, height) {
  const attempts = [1, 2, 3, 4];
  for (const factor of attempts) {
    let img = { data, width, height };
    if (factor > 1) {
      if (Math.min(width, height) / factor < MIN_SIDE) break;
      img = boxDownscale(data, width, height, factor);
    }
    const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
    if (code && typeof code.data === "string" && code.data.length) {
      return { ok: true, text: code.data, attempt: factor, box: qrBox(code.location, img.width, img.height) };
    }
  }
  return { ok: false, reason: NO_QR };
}

/**
 * The QR's bounding box as fractions of the image, from jsQR's corner points.
 *
 * :return: {x, y, w, h} in 0..1, or null when the corners are missing.
 */
export function qrBox(location, width, height) {
  const pts = ["topLeftCorner", "topRightCorner", "bottomLeftCorner", "bottomRightCorner"].map((k) => location?.[k]).filter(Boolean);
  if (pts.length !== 4 || !width || !height) return null;
  const clamp = (v) => Math.min(1, Math.max(0, v));
  const xs = pts.map((p) => p.x / width);
  const ys = pts.map((p) => p.y / height);
  const x = clamp(Math.min(...xs));
  const y = clamp(Math.min(...ys));
  return { x, y, w: clamp(Math.max(...xs)) - x, h: clamp(Math.max(...ys)) - y };
}

/**
 * Read a QR code from an image file in the browser: createImageBitmap, then a canvas,
 * then decodeFromRgba. Photos larger than MAX_SIDE are drawn scaled down.
 *
 * :param blob: A File or Blob.
 * :param jsQR: The jsQR function (window.jsQR from vendor/jsQR.js).
 * :return: A promise of {ok: true, text} or {ok: false, reason}.
 */
export async function decodeFromBlob(blob, jsQR) {
  if (typeof jsQR !== "function") return { ok: false, reason: "The QR reader did not load. Paste the QR text instead." };
  if (!blob || (blob.type && !/^image\/(png|jpeg|webp|gif|bmp)$/.test(blob.type))) return { ok: false, reason: NOT_IMAGE };
  let bitmap;
  try {
    bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
  } catch {
    return { ok: false, reason: NOT_IMAGE };
  }
  try {
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    return decodeFromRgba(jsQR, img.data, w, h);
  } finally {
    bitmap.close?.();
  }
}
