'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RawPrintServer, serverScript } = require('../rawprint.cjs');

// Stand-in for the PowerShell helper: same lines in and out.
const FAKE = `
const fs = require('fs');
process.stdout.write('READY\\n');
let buf = '';
process.stdin.on('data', (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf('\\n')) !== -1) {
    const req = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (req.printer === 'missing') { process.stdout.write('ERR Could not open printer (1801)\\n'); continue; }
    fs.appendFileSync(process.env.OUT, req.printer + ':' + fs.readFileSync(req.file).length + '\\n');
    process.stdout.write('OK\\n');
  }
});
`;

test('the helper is started once and takes jobs in order', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-raw-'));
  const fake = path.join(dir, 'fake.js');
  const out = path.join(dir, 'out.txt');
  fs.writeFileSync(fake, FAKE);
  process.env.OUT = out;
  const server = new RawPrintServer({ command: process.execPath, args: [fake], timeoutMs: 5000 });
  const files = [3, 5, 7].map((n, i) => {
    const f = path.join(dir, `job${i}.bin`);
    fs.writeFileSync(f, Buffer.alloc(n));
    return f;
  });
  const results = await Promise.all(files.map((f) => server.send('EPSON TM-T20III Receipt', f)));
  assert.deepStrictEqual(results.map((r) => r.success), [true, true, true]);
  assert.strictEqual(fs.readFileSync(out, 'utf8'), 'EPSON TM-T20III Receipt:3\nEPSON TM-T20III Receipt:5\nEPSON TM-T20III Receipt:7\n');
  const pid = server.proc.pid;
  await server.send('EPSON TM-T20III Receipt', files[0]);
  assert.strictEqual(server.proc.pid, pid, 'same helper reused');
  server.stop();
});

test('a printer error comes back as a message', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-raw-'));
  const fake = path.join(dir, 'fake.js');
  fs.writeFileSync(fake, FAKE);
  const f = path.join(dir, 'job.bin');
  fs.writeFileSync(f, Buffer.alloc(1));
  const server = new RawPrintServer({ command: process.execPath, args: [fake], timeoutMs: 5000 });
  const res = await server.send('missing', f);
  assert.deepStrictEqual(res, { success: false, message: 'Could not open printer (1801)' });
  server.stop();
});

test('a helper that never answers times out instead of hanging the print', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-raw-'));
  const silent = path.join(dir, 'silent.js');
  fs.writeFileSync(silent, "process.stdout.write('READY\\n'); setInterval(() => {}, 1000);");
  const server = new RawPrintServer({ command: process.execPath, args: [silent], timeoutMs: 300 });
  const res = await server.send('x', silent);
  assert.strictEqual(res.success, false);
  assert.match(res.message, /helper/);
});

test('the Windows helper script loads the printer code once, then loops', () => {
  const s = serverScript();
  assert.ok(s.indexOf('PerfectPosRawPrinter') < s.indexOf('READY'));
  assert.ok(s.includes('[Console]::In.ReadLine()'));
  assert.ok(!/\$env:PP_PRINTER/.test(s));
});
