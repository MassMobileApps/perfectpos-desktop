'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { toMonochrome, receiptJob, drawerJob, decodeRaster, fitWidth, DRAWER_KICK, INIT, CENTER, PRINT_WIDTH_DOTS, SAFE_WIDTH_DOTS } = require('../escpos.cjs');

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

test('a receipt picture becomes one print job: reset, centre, image, feed and cut', () => {
  const w = PRINT_WIDTH_DOTS;
  // ink across the middle 400 dots of a 576-dot picture
  const px = Buffer.alloc(w * 10 * 4, 255);
  for (const y of [0, 5]) for (let x = 88; x < 488; x++) { const i = (y * w + x) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
  const job = receiptJob(px, w, 10);
  assert.deepStrictEqual(job.subarray(0, 2), INIT);
  assert.deepStrictEqual(job.subarray(2, 5), CENTER);
  // GS v 0, 64 bytes (512 dots) across, 6 rows (rows below the last ink are dropped)
  assert.deepStrictEqual([...job.subarray(5, 13)], [0x1d, 0x76, 0x30, 0x00, 64, 0, 6, 0]);
  assert.deepStrictEqual([...job.subarray(-4)], [0x1d, 0x56, 66, 24]);
  const { rows, bytesPerRow } = decodeRaster(job);
  assert.strictEqual(bytesPerRow, 64);
  // 400 dots centred in 512: starts at dot 56 (byte 7)
  assert.strictEqual(rows[6], 0x00);
  assert.strictEqual(rows[7], 0xff);
  assert.strictEqual(rows[56], 0xff);
  assert.strictEqual(rows[57], 0x00);
  assert.strictEqual(rows[64], 0x00);
});

test('a picture wider than the safe width is scaled down evenly, never cut', () => {
  const w = 576;
  const px = Buffer.alloc(w * 100 * 4, 255);
  for (let y = 0; y < 100; y++) for (const x of [0, 575]) { const i = (y * w + x) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
  const mono = fitWidth(toMonochrome(px, w, 100), w, SAFE_WIDTH_DOTS);
  assert.strictEqual(mono.bytesPerRow, 64);
  assert.strictEqual(mono.height, Math.round(100 * 496 / 576));
  // both edges kept, with 1 mm (8 dots) clear on each side: ink at dots 8 and 503
  assert.strictEqual(mono.rows[0], 0x00);
  assert.strictEqual(mono.rows[1] & 0x80, 0x80);
  assert.strictEqual(mono.rows[62] & 0x01, 0x01);
  assert.strictEqual(mono.rows[63], 0x00);
});

test('long receipts are sent in bands and come back whole', () => {
  const w = 16;
  const h = 700;
  const job = receiptJob(bitmap(w, h, [0, 300, 699]), w, h);
  const bands = job.toString('latin1').split('\x1dv0').length - 1;
  assert.strictEqual(bands, 3);
  const { rows, bytesPerRow } = decodeRaster(job);
  assert.strictEqual(rows.length / bytesPerRow, 700);
  assert.ok(rows.subarray(699 * bytesPerRow, 700 * bytesPerRow).some((b) => b));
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
