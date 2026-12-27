'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { toMonochrome, receiptJob, drawerJob, decodeRaster, DRAWER_KICK, INIT, PRINT_WIDTH_DOTS } = require('../escpos.cjs');

function bitmap(width, height, blackRows, { bgra = false } = {}) {
  const px = Buffer.alloc(width * height * 4, 255);
  for (const y of blackRows) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      px[i] = px[i + 1] = px[i + 2] = 0;
      if (bgra) px[i + 2] = 0;
    }
  }
  return px;
}

test('a receipt picture becomes one print job: reset, image, feed and cut', () => {
  const w = PRINT_WIDTH_DOTS;
  const job = receiptJob(bitmap(w, 10, [0, 5]), w, 10);
  assert.deepStrictEqual(job.subarray(0, 2), INIT);
  // GS v 0, 72 bytes across, 6 rows (rows below the last ink are dropped)
  assert.deepStrictEqual([...job.subarray(2, 10)], [0x1d, 0x76, 0x30, 0x00, 72, 0, 6, 0]);
  assert.deepStrictEqual([...job.subarray(-4)], [0x1d, 0x56, 66, 24]);
  const { rows, bytesPerRow } = decodeRaster(job);
  assert.strictEqual(bytesPerRow, 72);
  assert.strictEqual(rows.length / 72, 6);
  assert.strictEqual(rows[0], 0xff);
  assert.strictEqual(rows[72], 0x00);
  assert.strictEqual(rows[5 * 72], 0xff);
});

test('long receipts are sent in bands and come back whole', () => {
  const w = 16;
  const h = 700;
  const job = receiptJob(bitmap(w, h, [0, 300, 699]), w, h);
  const bands = job.toString('latin1').split('\x1dv0').length - 1;
  assert.strictEqual(bands, 3);
  const { rows } = decodeRaster(job);
  assert.strictEqual(rows.length / 2, 700);
  assert.strictEqual(rows[699 * 2], 0xff);
});

test('the drawer opens only when asked', () => {
  const w = 8;
  const withDrawer = receiptJob(bitmap(w, 1, [0]), w, 1, { openDrawer: true });
  const without = receiptJob(bitmap(w, 1, [0]), w, 1);
  assert.ok(withDrawer.includes(DRAWER_KICK));
  assert.ok(!without.includes(DRAWER_KICK));
  assert.deepStrictEqual(drawerJob(), Buffer.concat([INIT, DRAWER_KICK]));
});

test('transparent and light pixels are paper, dark pixels print', () => {
  const px = Buffer.from([
    0, 0, 0, 0, // transparent black -> paper
    200, 200, 200, 255, // light grey -> paper
    90, 90, 90, 255, // dark grey -> ink
    0, 0, 255, 255, // pure blue (RGBA) -> dark enough to print
  ]);
  const mono = toMonochrome(px, 4, 1);
  assert.strictEqual(mono.rows[0], 0b00110000);
});
