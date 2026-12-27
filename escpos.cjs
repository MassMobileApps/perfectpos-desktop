'use strict';
/*
 * Direct receipt printing (ESC/POS).
 *
 * Some receipt printer drivers (Epson TM-T20III on Windows) ignore the page
 * length an app asks for and use their own paper size: on 80 x 297 mm long
 * receipts are cut off, on 80 x 3276 mm a long blank strip feeds out. Printing
 * through the Windows page system can't fix that, so in "direct" mode the
 * receipt is drawn as a picture and sent to the printer as ESC/POS commands
 * (the receipt printer's own language): print this image, feed, cut. The
 * receipt is exactly as long as it is, on any driver.
 *
 * This file has no Electron or OS code so it can be tested on its own.
 */

/** Dots across the printable area of an 80 mm printer at 203 dpi (72 mm). */
const PRINT_WIDTH_DOTS = 576;
/**
 * Width actually sent: 64 mm (512 dots). Epson TM printers can be set to a
 * 72 mm (576-dot) or a 64 mm (512-dot) print area; a 576-dot picture on a
 * 512-dot printer loses its right side. 512 dots fits both, and the picture is
 * centred (ESC a 1) so it sits in the middle of the paper on either setting.
 */
const SAFE_WIDTH_DOTS = 512;

const ESC = 0x1b;
const GS = 0x1d;

/** ESC @ — reset the printer to its defaults. */
const INIT = Buffer.from([ESC, 0x40]);

/** ESC a n — justification: 1 centres what follows (raster images included), 0 back to left. */
const CENTER = Buffer.from([ESC, 0x61, 1]);
const LEFT = Buffer.from([ESC, 0x61, 0]);

/** ESC p 0 25 250 — pulse the cash drawer on pin 2 (50 ms on, 500 ms off). */
const DRAWER_KICK = Buffer.from([ESC, 0x70, 0x00, 0x19, 0xfa]);

/** Feed `lines` lines then cut (GS V 66 n: feed to the cutter + n, partial cut). */
function feedAndCut(feedDots = 0) {
  return Buffer.from([GS, 0x56, 66, Math.max(0, Math.min(255, feedDots))]);
}

/**
 * Turns an RGBA or BGRA bitmap into 1-bit rows (1 = black), dropping blank
 * rows at the bottom. `threshold` is the brightness (0–255) below which a dot
 * prints.
 */
function toMonochrome(pixels, width, height, { threshold = 160, bgra = false } = {}) {
  const bytesPerRow = Math.ceil(width / 8);
  const rows = Buffer.alloc(bytesPerRow * height);
  let lastInk = -1;
  const r = bgra ? 2 : 0;
  const b = bgra ? 0 : 2;
  for (let y = 0; y < height; y++) {
    let ink = false;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = pixels[i + 3] / 255;
      // Transparent counts as white paper.
      const lum = (0.299 * pixels[i + r] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + b]) * a + 255 * (1 - a);
      if (lum < threshold) {
        rows[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7);
        ink = true;
      }
    }
    if (ink) lastInk = y;
  }
  const usedHeight = lastInk + 1;
  return { rows: rows.subarray(0, usedHeight * bytesPerRow), bytesPerRow, height: usedHeight };
}

/**
 * Fits 1-bit rows into `target` dots across: the printed part (left to right
 * edge of the ink) is centred; if it's wider than `target` it is scaled down
 * evenly (both ways, so letters keep their shape).
 */
function fitWidth(mono, srcWidth, target = SAFE_WIDTH_DOTS, margin = 8) {
  const { rows, bytesPerRow, height } = mono;
  const bit = (y, x) => (rows[y * bytesPerRow + (x >> 3)] >> (7 - (x & 7))) & 1;
  let minX = srcWidth;
  let maxX = -1;
  for (let y = 0; y < height; y++) {
    const base = y * bytesPerRow;
    for (let b = 0; b < bytesPerRow; b++) {
      if (!rows[base + b]) continue;
      for (let k = 0; k < 8; k++) {
        const x = b * 8 + k;
        if (x < srcWidth && (rows[base + b] >> (7 - k)) & 1) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
  }
  const outBytes = Math.ceil(target / 8);
  if (maxX < 0) return { rows: Buffer.alloc(0), bytesPerRow: outBytes, height: 0 };
  const inkW = maxX - minX + 1;
  // Keep `margin` dots (1 mm) clear on each side.
  const room = Math.max(8, target - 2 * margin);
  const scale = inkW > room ? room / inkW : 1;
  const outW = Math.round(inkW * scale);
  const outH = Math.max(1, Math.round(height * scale));
  const x0 = Math.floor((target - outW) / 2);
  const out = Buffer.alloc(outBytes * outH);
  for (let y = 0; y < outH; y++) {
    const sy = scale === 1 ? y : Math.min(height - 1, Math.round((y * (height - 1)) / Math.max(1, outH - 1)));
    for (let x = 0; x < outW; x++) {
      const sx = minX + (scale === 1 ? x : Math.round((x * (inkW - 1)) / Math.max(1, outW - 1)));
      if (bit(sy, sx)) {
        const tx = x0 + x;
        out[y * outBytes + (tx >> 3)] |= 0x80 >> (tx & 7);
      }
    }
  }
  return { rows: out, bytesPerRow: outBytes, height: outH };
}

/** ESC J n — feed n dots (1/203 in) without printing; repeated for longer gaps. */
function feedDots(n) {
  const parts = [];
  while (n > 0) {
    const k = Math.min(255, n);
    parts.push(Buffer.from([ESC, 0x4a, k]));
    n -= k;
  }
  return Buffer.concat(parts);
}

function rowIsBlank(mono, y) {
  const start = y * mono.bytesPerRow;
  for (let i = start; i < start + mono.bytesPerRow; i++) if (mono.rows[i]) return false;
  return true;
}

/**
 * GS v 0 raster image commands for 1-bit rows. Printing a picture is slower
 * than feeding paper, so runs of blank rows (the space between lines of text)
 * are sent as paper feeds (ESC J) instead of picture data, and the printed
 * parts go in small bands so the printer keeps printing while the next band
 * arrives instead of stopping and starting.
 */
function rasterCommands(mono, bandRows = 64, minGap = 8) {
  const parts = [];
  const band = (y0, y1) => {
    for (let y = y0; y < y1; y += bandRows) {
      const h = Math.min(bandRows, y1 - y);
      parts.push(
        Buffer.from([GS, 0x76, 0x30, 0x00, mono.bytesPerRow & 0xff, (mono.bytesPerRow >> 8) & 0xff, h & 0xff, (h >> 8) & 0xff]),
        mono.rows.subarray(y * mono.bytesPerRow, (y + h) * mono.bytesPerRow),
      );
    }
  };
  let y = 0;
  let inkStart = 0;
  while (y < mono.height) {
    if (!rowIsBlank(mono, y)) { y++; continue; }
    let gapEnd = y;
    while (gapEnd < mono.height && rowIsBlank(mono, gapEnd)) gapEnd++;
    // Short gaps (inside a line of text) stay part of the picture.
    if (gapEnd - y >= minGap) {
      band(inkStart, y);
      parts.push(feedDots(gapEnd - y));
      inkStart = gapEnd;
    }
    y = gapEnd;
  }
  band(inkStart, mono.height);
  return Buffer.concat(parts);
}

/**
 * The whole job for one receipt picture: reset, optional drawer pulse, the
 * image, a short gap, cut.
 */
function receiptJob(pixels, width, height, { bgra = false, openDrawer = false, threshold, printWidth = SAFE_WIDTH_DOTS } = {}) {
  const mono = fitWidth(toMonochrome(pixels, width, height, { bgra, threshold }), width, printWidth);
  return Buffer.concat([
    INIT,
    openDrawer ? DRAWER_KICK : Buffer.alloc(0),
    CENTER,
    rasterCommands(mono),
    LEFT,
    feedAndCut(24),
  ]);
}

/** Just the drawer pulse, for "Open cash drawer" without a receipt. */
function drawerJob() {
  return Buffer.concat([INIT, DRAWER_KICK]);
}

/**
 * Reads GS v 0 images back out of a job (for tests): returns the 1-bit rows in
 * print order and the width in bytes.
 */
function decodeRaster(job) {
  const out = [];
  let bytesPerRow = 0;
  let pendingFeed = 0;
  for (let i = 0; i < job.length; i++) {
    if (job[i] === GS && job[i + 1] === 0x76 && job[i + 2] === 0x30) {
      const xb = job[i + 4] | (job[i + 5] << 8);
      const h = job[i + 6] | (job[i + 7] << 8);
      bytesPerRow = xb;
      if (pendingFeed) { out.push(Buffer.alloc(pendingFeed * xb)); pendingFeed = 0; }
      out.push(job.subarray(i + 8, i + 8 + xb * h));
      i += 7 + xb * h;
    } else if (job[i] === ESC && job[i + 1] === 0x4a) {
      pendingFeed += job[i + 2];
      i += 2;
    } else if (job[i] === GS && job[i + 1] === 0x56) {
      break; // the cut ends the receipt
    }
  }
  return { rows: Buffer.concat(out), bytesPerRow };
}

module.exports = {
  PRINT_WIDTH_DOTS,
  SAFE_WIDTH_DOTS,
  INIT,
  CENTER,
  fitWidth,
  DRAWER_KICK,
  toMonochrome,
  rasterCommands,
  feedDots,
  receiptJob,
  drawerJob,
  feedAndCut,
  decodeRaster,
};
