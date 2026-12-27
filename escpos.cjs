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

const ESC = 0x1b;
const GS = 0x1d;

/** ESC @ — reset the printer to its defaults. */
const INIT = Buffer.from([ESC, 0x40]);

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
 * GS v 0 raster image commands for 1-bit rows, in bands (printers buffer a
 * limited amount per command; 256 rows keeps every model happy).
 */
function rasterCommands(mono, bandRows = 256) {
  const parts = [];
  for (let y = 0; y < mono.height; y += bandRows) {
    const h = Math.min(bandRows, mono.height - y);
    const header = Buffer.from([
      GS, 0x76, 0x30, 0x00,
      mono.bytesPerRow & 0xff, (mono.bytesPerRow >> 8) & 0xff,
      h & 0xff, (h >> 8) & 0xff,
    ]);
    parts.push(header, mono.rows.subarray(y * mono.bytesPerRow, (y + h) * mono.bytesPerRow));
  }
  return Buffer.concat(parts);
}

/**
 * The whole job for one receipt picture: reset, optional drawer pulse, the
 * image, a short gap, cut.
 */
function receiptJob(pixels, width, height, { bgra = false, openDrawer = false, threshold } = {}) {
  const mono = toMonochrome(pixels, width, height, { bgra, threshold });
  return Buffer.concat([
    INIT,
    openDrawer ? DRAWER_KICK : Buffer.alloc(0),
    rasterCommands(mono),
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
  for (let i = 0; i < job.length; i++) {
    if (job[i] === GS && job[i + 1] === 0x76 && job[i + 2] === 0x30) {
      const xb = job[i + 4] | (job[i + 5] << 8);
      const h = job[i + 6] | (job[i + 7] << 8);
      bytesPerRow = xb;
      out.push(job.subarray(i + 8, i + 8 + xb * h));
      i += 7 + xb * h;
    }
  }
  return { rows: Buffer.concat(out), bytesPerRow };
}

module.exports = {
  PRINT_WIDTH_DOTS,
  INIT,
  DRAWER_KICK,
  toMonochrome,
  rasterCommands,
  receiptJob,
  drawerJob,
  feedAndCut,
  decodeRaster,
};
