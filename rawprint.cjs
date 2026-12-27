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
const { execFile } = require('child_process');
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

/** Sends `bytes` to `printer` (its exact name as Windows / CUPS lists it). */
async function sendRaw(printer, bytes, platform = process.platform) {
  if (!printer) return { success: false, message: 'No receipt printer chosen' };
  const file = path.join(os.tmpdir(), `pp-raw-${Date.now()}-${Math.random().toString(36).slice(2)}.bin`);
  fs.writeFileSync(file, bytes);
  try {
    if (platform === 'win32') {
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

module.exports = { sendRaw, WINDOWS_SCRIPT };
