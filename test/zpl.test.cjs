'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { monoHex, labelZpl, tagsJob, dots } = require('../zpl.cjs');

const px = (w, h, fill) => { const b = Buffer.alloc(w * h * 4, 255); if (fill) fill(b, w); return b; };
const black = (b, w, x, y) => { const i = (y * w + x) * 4; b[i] = b[i + 1] = b[i + 2] = 0; b[i + 3] = 255; };

test('label size in dots at 203 dpi', () => {
  assert.strictEqual(dots(2.4), 487);
  assert.strictEqual(dots(1.3), 264);
});

test('dark pixels become set bits, left to right', () => {
  const b = px(10, 1, (b, w) => { black(b, w, 0, 0); black(b, w, 9, 0); });
  const m = monoHex(b, 10, 1);
  assert.strictEqual(m.bytesPerRow, 2);
  assert.strictEqual(m.hex, '8040');
  assert.strictEqual(m.ink, true);
});

test('a label is sized exactly, in tear-off mode', () => {
  const b = px(16, 2, (b, w) => black(b, w, 3, 1));
  const z = labelZpl(b, 16, 2, { widthDots: 487, heightDots: 264 });
  assert.match(z, /^\^XA/);
  assert.match(z, /\^MMT/);
  assert.match(z, /\^PW487/);
  assert.match(z, /\^LL264/);
  assert.match(z, /\^GFA,4,4,2,,1,\^FS/);
  assert.match(z, /\^XZ$/);
});

test('stacked tags split into one label each; blank ones are skipped', () => {
  const w = 16, lh = 4;
  const b = px(w, lh * 3, (b, w) => { black(b, w, 1, 0); black(b, w, 2, 9); });
  const job = tagsJob(b, w, lh * 3, lh, { widthDots: w });
  assert.strictEqual(job.labels, 2);
  assert.strictEqual(job.zpl.toString().match(/\^XA/g).length, 2);
});

test('shifting left uses label shift, right uses the field origin', () => {
  const b = px(8, 1, (b, w) => black(b, w, 0, 0));
  assert.match(labelZpl(b, 8, 1, { shiftDots: -12 }), /\^LS-12[\s\S]*\^FO0,0/);
  assert.match(labelZpl(b, 8, 1, { shiftDots: 9 }), /\^LS0[\s\S]*\^FO9,0/);
});

// Decoder for the ZPL compressed graphic format, to check round trips.
function decompress(data, bytesPerRow) {
  const rowLen = bytesPerRow * 2; const rows = []; let cur = ''; let count = 0;
  const pushRow = (r) => { rows.push(r); cur = ''; };
  for (const c of data) {
    if (c >= 'G' && c <= 'Y') { count += c.charCodeAt(0) - 0x46; continue; }
    if (c >= 'g' && c <= 'z') { count += (c.charCodeAt(0) - 0x66) * 20; continue; }
    if (c === ':') { pushRow(rows[rows.length - 1]); continue; }
    if (c === ',') { pushRow(cur.padEnd(rowLen, '0')); continue; }
    if (c === '!') { pushRow(cur.padEnd(rowLen, 'F')); continue; }
    cur += c.repeat(count || 1); count = 0;
    if (cur.length === rowLen) pushRow(cur);
  }
  return rows.join('');
}

test('graphic compression round-trips', () => {
  const { compressRows, runCount } = require('../zpl.cjs');
  assert.strictEqual(runCount(1), 'G');
  assert.strictEqual(runCount(19), 'Y');
  assert.strictEqual(runCount(20), 'g');
  assert.strictEqual(runCount(61), 'iG');
  assert.strictEqual(runCount(445), 'zhK');
  const bpr = 61;
  const rows = ['0'.repeat(122), 'F'.repeat(122), 'F'.repeat(122), 'A0'.repeat(60) + 'FF', '12345'.padEnd(122, '0'), '7'.repeat(60) + 'F'.repeat(62)];
  const hex = rows.join('');
  const c = compressRows(hex, bpr);
  assert.strictEqual(decompress(c, bpr), hex);
  assert.ok(c.length < hex.length / 3);
});
