const test = require('node:test');
const assert = require('node:assert');
const { classifyOpenUrl, isNewer, pickPrinter } = require('../lib.cjs');

test('print windows and our own pages open inside the app', () => {
  assert.equal(classifyOpenUrl(''), 'app');
  assert.equal(classifyOpenUrl('about:blank'), 'app');
  assert.equal(classifyOpenUrl('blob:https://www.perfectpos.store/1234'), 'app');
  assert.equal(classifyOpenUrl('https://www.perfectpos.store/backoffice/reports'), 'app');
  assert.equal(classifyOpenUrl('https://perfectpos.store/receipt/1'), 'app');
});

test('other sites go to the browser, odd schemes are blocked', () => {
  assert.equal(classifyOpenUrl('https://maps.google.com/?q=x'), 'external');
  assert.equal(classifyOpenUrl('https://evilperfectpos.store/'), 'external');
  assert.equal(classifyOpenUrl('mailto:a@b.com'), 'external');
  assert.equal(classifyOpenUrl('file:///etc/passwd'), 'block');
  assert.equal(classifyOpenUrl('javascript:alert(1)'), 'block');
});

test('version comparison', () => {
  assert.equal(isNewer('v1.1.0', '1.0.4'), true);
  assert.equal(isNewer('1.0.4', '1.0.4'), false);
  assert.equal(isNewer('1.0.10', '1.0.9'), true);
  assert.equal(isNewer('1.0.0', '1.1.0'), false);
});

test('missing saved printer falls back to the default', () => {
  const printers = [{ name: 'EPSON TM-T88', isDefault: false }, { name: 'Office', isDefault: true }];
  assert.deepEqual(pickPrinter('EPSON TM-T88', printers), { deviceName: 'EPSON TM-T88', missing: null });
  assert.deepEqual(pickPrinter('Old Printer', printers), { deviceName: 'Office', missing: 'Old Printer' });
  assert.deepEqual(pickPrinter(undefined, printers), { deviceName: 'Office', missing: null });
});
