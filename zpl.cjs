'use strict';
/*
 * Price tags straight to a Zebra label printer, as ZPL.
 *
 * Printing a tag page through the Windows driver left the right side cut off
 * (the driver's label width / printable area doesn't match the page) and the
 * last tag stopped inside the printer instead of at the tear bar. Here each tag
 * is drawn as a picture at the printer's own resolution (203 dpi on the
 * ZD220/ZD230/ZD420 range) and sent as a ZPL graphic with the exact label size
 * (^PW / ^LL) and tear-off mode (^MMT), which moves every label, the last one
 * included, out to the tear bar.
 */

const ZEBRA_DPI = 203;
/** Pixels darker than this (0–255 luminance) print as black. */
const THRESHOLD = 160;

/** Dots for a length in inches at the printer's resolution. */
const dots = (inches, dpi = ZEBRA_DPI) => Math.round(inches * dpi);

/**
 * One label's picture (BGRA or RGBA rows) → the ^GFA hex data.
 * Returns { bytesPerRow, total, hex }.
 */
function monoHex(pixels, width, height, { bgra = true, threshold = THRESHOLD } = {}) {
  const bytesPerRow = Math.ceil(width / 8);
  const out = Buffer.alloc(bytesPerRow * height);
  let ink = false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const r = pixels[bgra ? i + 2 : i];
      const g = pixels[i + 1];
      const b = pixels[bgra ? i : i + 2];
      const a = pixels[i + 3];
      // Transparent counts as white paper.
      const lum = a < 128 ? 255 : 0.299 * r + 0.587 * g + 0.114 * b;
      if (lum < threshold) { out[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7); ink = true; }
    }
  }
  return { bytesPerRow, total: out.length, hex: out.toString('hex').toUpperCase(), ink };
}

// ZPL graphic compression: a run of the same hex digit is written as a count
// (G–Y = 1–19, g–z = 20–400 in steps of 20) and the digit; "," fills the rest
// of the row with 0, "!" with F, and ":" repeats the row above. About ten times
// smaller for price tags, so long runs go out quickly over USB or the network.
function runCount(n) {
  let out = '';
  while (n >= 400) { out += 'z'; n -= 400; }
  if (n >= 20) { out += String.fromCharCode(0x66 + Math.floor(n / 20)); n %= 20; }
  if (n > 0) out += String.fromCharCode(0x46 + n);
  return out;
}

function compressRows(hex, bytesPerRow) {
  const rowLen = bytesPerRow * 2;
  let out = '';
  let prev = null;
  for (let i = 0; i < hex.length; i += rowLen) {
    const row = hex.slice(i, i + rowLen);
    if (row === prev) { out += ':'; continue; }
    prev = row;
    const trimmed = row.replace(/0+$/, '');
    let enc = '';
    let j = 0;
    const body = trimmed.length < row.length ? trimmed : row.replace(/F+$/, '');
    while (j < body.length) {
      let k = j;
      while (k < body.length && body[k] === body[j]) k++;
      const n = k - j;
      enc += (n > 1 ? runCount(n) : '') + body[j];
      j = k;
    }
    if (trimmed.length < row.length) enc += ',';
    else if (body.length < row.length) enc += '!';
    out += enc;
  }
  return out;
}

/**
 * ZPL for one label. `shiftDots` moves the picture right (+) or left (−) to
 * line it up with labels that sit slightly off the printhead's start.
 */
function labelZpl(pixels, width, height, { widthDots, heightDots, bgra = true, shiftDots = 0, darkness } = {}) {
  const { bytesPerRow, total, hex, ink } = monoHex(pixels, width, height, { bgra });
  if (!ink) return null;
  const pw = widthDots || width;
  const ll = heightDots || height;
  const x = Math.max(0, Math.round(shiftDots));
  return [
    '^XA',
    '^MMT', // tear-off: feed the printed label out to the tear bar
    `^PW${pw}`,
    `^LL${ll}`,
    `^LS${Math.min(0, Math.round(shiftDots))}`,
    '^LH0,0',
    ...(Number.isFinite(darkness) ? [`~SD${Math.max(0, Math.min(30, Math.round(darkness)))}`] : []),
    `^FO${x},0^GFA,${total},${total},${bytesPerRow},${compressRows(hex, bytesPerRow)}^FS`,
    '^PQ1',
    '^XZ',
  ].join('\n');
}

/**
 * Splits a tall picture of stacked tags into one picture per tag and builds
 * the whole job. Blank labels (nothing dark at all) are skipped.
 */
function tagsJob(pixels, width, height, labelHeight, opts = {}) {
  const bgra = opts.bgra !== false;
  const rowBytes = width * 4;
  // Each tag's first row when known (opts.starts), else every labelHeight rows.
  const starts = Array.isArray(opts.starts) && opts.starts.length
    ? opts.starts
    : Array.from({ length: Math.max(1, Math.round(height / labelHeight)) }, (_, n) => n * labelHeight);
  const parts = [];
  for (const start of starts) {
    const rows = Math.min(labelHeight, height - start);
    if (rows <= 0) break;
    const slice = pixels.subarray(start * rowBytes, (start + rows) * rowBytes);
    const zpl = labelZpl(slice, width, rows, { ...opts, bgra, heightDots: labelHeight });
    if (zpl) parts.push(zpl);
  }
  return { zpl: Buffer.from(parts.join('\n'), 'ascii'), labels: parts.length };
}

module.exports = { ZEBRA_DPI, THRESHOLD, dots, monoHex, labelZpl, tagsJob, compressRows, runCount };
