'use strict';
/*
 * Sends bytes straight to a printer, skipping its driver's page handling.
 *
 * Windows: the print spooler with the "RAW" data type (winspool OpenPrinter /
 * StartDocPrinter / WritePrinter), called through PowerShell so the app needs
 * no native modules. The printer name and file path go in environment
 * variables, never into the script text.
 * Mac / Linux: CUPS `lp -o raw`.
 */
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// The C# helper is compiled once into a DLL in the temp folder and reused, so
// a receipt doesn't wait for it to be built each time; a broken DLL is rebuilt.
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
$src = @"
using System;
using System.Runtime.InteropServices;
public static class PerfectPosRawPrinter {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }
  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool OpenPrinter(string name, out IntPtr handle, IntPtr defaults);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool ClosePrinter(IntPtr handle);
  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern int StartDocPrinter(IntPtr handle, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFO info);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndDocPrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool StartPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool EndPagePrinter(IntPtr handle);
  [DllImport("winspool.drv", SetLastError = true)]
  static extern bool WritePrinter(IntPtr handle, byte[] bytes, int count, out int written);
  public static void Send(string printer, byte[] bytes) {
    IntPtr h;
    if (!OpenPrinter(printer, out h, IntPtr.Zero)) throw new Exception("Could not open printer (" + Marshal.GetLastWin32Error() + ")");
    try {
      var info = new DOCINFO { pDocName = "PerfectPOS receipt", pDataType = "RAW" };
      if (StartDocPrinter(h, 1, info) == 0) throw new Exception("Printer refused the job (" + Marshal.GetLastWin32Error() + ")");
      try {
        StartPagePrinter(h);
        int written;
        if (!WritePrinter(h, bytes, bytes.Length, out written) || written != bytes.Length) throw new Exception("Printer did not take the whole receipt (" + Marshal.GetLastWin32Error() + ")");
        EndPagePrinter(h);
      } finally { EndDocPrinter(h); }
    } finally { ClosePrinter(h); }
  }
}
"@
if (-not ('PerfectPosRawPrinter' -as [type])) {
  $dll = Join-Path $env:TEMP 'PerfectPosRawPrinter-v1.dll'
  try {
    if (-not (Test-Path $dll)) { Add-Type -TypeDefinition $src -OutputAssembly $dll -OutputType Library }
    Add-Type -Path $dll
  } catch {
    Remove-Item $dll -ErrorAction SilentlyContinue
    Add-Type -TypeDefinition $src
  }
}
[PerfectPosRawPrinter]::Send($env:PP_PRINTER, [System.IO.File]::ReadAllBytes($env:PP_FILE))
`;

function run(cmd, args, env) {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: { ...process.env, ...env }, timeout: 20000, windowsHide: true }, (err, _stdout, stderr) => {
      if (err) resolve({ success: false, message: (String(stderr || '').trim().split(/\r?\n/).pop() || err.message).slice(0, 300) });
      else resolve({ success: true, message: '' });
    });
  });
}

// ---------- Windows: one helper kept running ----------
// Starting PowerShell and loading the helper takes a second or two, which made
// every receipt slow. The helper is started once and kept running; each job
// is one line in ({"printer","file"}) and one line back ("OK" or "ERR …").
const SERVER_LOOP = `
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  try {
    $req = $line | ConvertFrom-Json
    [PerfectPosRawPrinter]::Send($req.printer, [System.IO.File]::ReadAllBytes($req.file))
    [Console]::Out.WriteLine('OK')
  } catch {
    [Console]::Out.WriteLine('ERR ' + ($_.Exception.Message -replace '[\r\n]+', ' '))
  }
  [Console]::Out.Flush()
}
`;

/** The Windows script with the loop instead of a single send. */
function serverScript() {
  const lines = WINDOWS_SCRIPT.trim().split('\n');
  // Drop the final one-shot Send line; keep the helper loading.
  const body = lines.filter((l) => !/^\[PerfectPosRawPrinter\]::Send\(\$env:PP_PRINTER/.test(l)).join('\n');
  return `${body}\n[Console]::Out.WriteLine('READY')\n[Console]::Out.Flush()\n${SERVER_LOOP}`;
}

class RawPrintServer {
  constructor({ command = 'powershell.exe', args, timeoutMs = 20000 } = {}) {
    this.command = command;
    this.args = args;
    this.timeoutMs = timeoutMs;
    this.proc = null;
    this.ready = null;
    this.queue = Promise.resolve();
    this.buffer = '';
    this.waiters = [];
  }

  start() {
    if (this.ready) return this.ready;
    const script = path.join(os.tmpdir(), 'perfectpos-rawprint-v1.ps1');
    let args = this.args;
    if (!args) {
      fs.writeFileSync(script, serverScript(), 'utf8');
      args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script];
    }
    this.ready = new Promise((resolve, reject) => {
      let proc;
      try {
        proc = spawn(this.command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (e) {
        reject(e);
        return;
      }
      this.proc = proc;
      const fail = (err) => {
        this.stop();
        reject(err);
      };
      const startTimer = setTimeout(() => fail(new Error('Printer helper did not start')), this.timeoutMs);
      proc.on('error', (e) => { clearTimeout(startTimer); fail(e); });
      proc.on('exit', () => {
        clearTimeout(startTimer);
        const waiters = this.waiters.splice(0);
        waiters.forEach((w) => w('ERR printer helper stopped'));
        this.proc = null;
        this.ready = null;
        reject(new Error('Printer helper stopped'));
      });
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk) => {
        this.buffer += chunk;
        let i;
        while ((i = this.buffer.indexOf('\n')) !== -1) {
          const line = this.buffer.slice(0, i).replace(/\r$/, '');
          this.buffer = this.buffer.slice(i + 1);
          if (line === 'READY') { clearTimeout(startTimer); resolve(); continue; }
          if (line === 'OK' || line.startsWith('ERR')) {
            const w = this.waiters.shift();
            if (w) w(line);
          }
        }
      });
      proc.stderr.on('data', () => { /* PowerShell progress noise */ });
    });
    this.ready.catch(() => {});
    return this.ready;
  }

  stop() {
    const p = this.proc;
    this.proc = null;
    this.ready = null;
    if (p) { try { p.kill(); } catch { /* noop */ } }
  }

  /** One job at a time, in order. */
  send(printer, file) {
    const run = async () => {
      await this.start();
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          const idx = this.waiters.indexOf(done);
          if (idx !== -1) this.waiters.splice(idx, 1);
          this.stop();
          resolve({ success: false, message: 'Printer helper timed out' });
        }, this.timeoutMs);
        const done = (line) => {
          clearTimeout(timer);
          resolve(line === 'OK' ? { success: true, message: '' } : { success: false, message: line.replace(/^ERR\s*/, '') });
        };
        this.waiters.push(done);
        this.proc.stdin.write(JSON.stringify({ printer, file }) + '\n');
      });
    };
    const job = this.queue.then(run, run);
    this.queue = job.catch(() => {});
    return job;
  }
}

let server = null;
/** Starts the Windows helper ahead of the first receipt (no-op elsewhere). */
function warmUp(platform = process.platform) {
  if (platform !== 'win32') return;
  if (!server) server = new RawPrintServer();
  server.start().catch(() => {});
}

/** Sends `bytes` to `printer` (its exact name as Windows / CUPS lists it). */
async function sendRaw(printer, bytes, platform = process.platform) {
  if (!printer) return { success: false, message: 'No receipt printer chosen' };
  const file = path.join(os.tmpdir(), `pp-raw-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(file, bytes);
  try {
    if (platform === 'win32') {
      if (!server) server = new RawPrintServer();
      try {
        const res = await server.send(printer, file);
        if (res.success) return res;
        // A printer error is real; a helper problem falls through to the one-off way.
        if (!/helper/i.test(res.message)) return res;
      } catch {
        /* helper couldn't start: one-off below */
      }
      return await run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', WINDOWS_SCRIPT],
        { PP_PRINTER: printer, PP_FILE: file },
      );
    }
    return await run('lp', ['-d', printer, '-o', 'raw', file], {});
  } finally {
    try { fs.unlinkSync(file); } catch { /* noop */ }
  }
}

module.exports = { sendRaw, warmUp, RawPrintServer, serverScript, WINDOWS_SCRIPT };
