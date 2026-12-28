const { app, BrowserWindow, ipcMain, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { checkForUpdates, startAutoUpdates, DOWNLOAD_PAGE } = require('./updater.cjs');
const { classifyOpenUrl, pickPrinter } = require('./lib.cjs');
const { receiptJob, drawerJob } = require('./escpos.cjs');
const { sendRaw, warmUp } = require('./rawprint.cjs');
const { renderReceipt } = require('./receipt-render.cjs');
const { renderTags } = require('./tag-render.cjs');
const { tagsJob } = require('./zpl.cjs');

const APP_URL = process.env.PERFECTPOS_URL || 'https://www.perfectpos.store/auth?desktop=1';

// One PerfectPOS per computer: a second double-click brings the open window
// forward instead of starting a second register session.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

// ---------- persisted per-machine settings ----------
const DEFAULT_SETTINGS = { printers: {}, kiosk: false, autoLaunch: false };

function settingsFile() {
  return path.join(app.getPath('userData'), 'perfectpos-desktop.json');
}

function readSettings() {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function writeSettings(next) {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to persist desktop settings', e);
  }
  return next;
}

let mainWindow = null;

// ---------- menu ----------
// A real menu keeps copy/paste working on Mac (Cmd+C / Cmd+V come from the
// Edit menu) and gives reload, zoom and a way out of register mode. On Windows
// the bar stays hidden until Alt is pressed.
function setKiosk(on) {
  const s = readSettings();
  s.kiosk = !!on;
  writeSettings(s);
  if (mainWindow) mainWindow.setKiosk(!!on);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    { label: 'File', submenu: [isMac ? { role: 'close' } : { role: 'quit', label: 'Exit PerfectPOS' }] },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        {
          label: 'Register mode on / off',
          accelerator: 'CmdOrCtrl+Shift+K',
          click: () => setKiosk(!(mainWindow && mainWindow.isKiosk())),
        },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        { label: 'Check for updates…', click: () => checkForUpdates({ silent: false }) },
        { label: 'Download page', click: () => shell.openExternal(DOWNLOAD_PAGE) },
        { type: 'separator' },
        { label: `PerfectPOS ${app.getVersion()}`, enabled: false },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ---------- main window ----------
function showOffline(win, failedUrl) {
  const target = failedUrl && /^https?:/i.test(failedUrl) ? failedUrl : APP_URL;
  win.loadFile(path.join(__dirname, 'offline.html'), { query: { target } }).catch(() => {});
}

function createWindow() {
  const settings = readSettings();
  const bounds = settings.windowBounds || {};
  mainWindow = new BrowserWindow({
    width: bounds.width || 1440,
    height: bounds.height || 900,
    x: bounds.x,
    y: bounds.y,
    minWidth: 800,
    minHeight: 600,
    show: false,
    backgroundColor: '#1a1d24',
    autoHideMenuBar: true,
    title: 'PerfectPOS',
    icon: path.join(__dirname, 'build', 'icon.png'),
    kiosk: !!settings.kiosk,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      plugins: true, // built-in PDF viewer for exported PDFs
      spellcheck: true,
    },
  });

  if (settings.windowMaximized !== false) mainWindow.maximize();
  mainWindow.once('ready-to-show', () => mainWindow && mainWindow.show());

  // Print windows (window.open('') + document.write), blob PDFs and our own
  // pages open inside PerfectPOS; they inherit the preload, so printing from
  // them still goes silently to the mapped printer. Other sites open in the
  // normal browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const kind = classifyOpenUrl(url);
    if (kind === 'app') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1000,
          height: 800,
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          icon: path.join(__dirname, 'build', 'icon.png'),
        },
      };
    }
    if (kind === 'external') shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, _desc, validatedURL, isMainFrame) => {
    // -3 is an aborted load (a redirect or a new navigation), not an outage.
    if (!isMainFrame || code === -3 || String(validatedURL).startsWith('file:')) return;
    showOffline(mainWindow, validatedURL);
  });

  const saveBounds = () => {
    if (!mainWindow || mainWindow.isKiosk() || mainWindow.isFullScreen()) return;
    const s = readSettings();
    s.windowMaximized = mainWindow.isMaximized();
    if (!s.windowMaximized) s.windowBounds = mainWindow.getBounds();
    writeSettings(s);
  };
  mainWindow.on('close', saveBounds);
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.loadURL(APP_URL).catch(() => { /* did-fail-load shows the offline page */ });
}

// ---------- printing ----------
async function listPrinters(sender) {
  try {
    return await sender.getPrintersAsync();
  } catch (e) {
    console.error('Failed to list printers', e);
    return [];
  }
}

// Page sizes (microns) for the roll/label document types so the driver does not
// default to Letter and eject a blank sheet.
const PAGE_SIZES = {
  label: { width: 61000, height: 33000 },
  tag: { width: 61000, height: 33000 },
};

async function waitForPrintableContent(win) {
  try {
    return await win.webContents.executeJavaScript(`(async () => {
      if (document.fonts && document.fonts.ready) await document.fonts.ready;
      await Promise.all(Array.from(document.images).map((image) => {
        if (image.complete) return image.decode ? image.decode().catch(() => {}) : Promise.resolve();
        return new Promise((resolve) => {
          image.addEventListener('load', resolve, { once: true });
          image.addEventListener('error', resolve, { once: true });
        });
      }));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Math.max(document.body.scrollHeight, document.documentElement.scrollHeight, 1);
    })()`);
  } catch (e) {
    console.error('Failed to measure print content', e);
    return 0;
  }
}

function printHtml(html, options = {}) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        javascript: true,
        webSecurity: false, // allow the page's own https assets/fonts to load
      },
    });

    let done = false;
    let tmpFile = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      try { win.destroy(); } catch { /* noop */ }
      if (tmpFile) { try { fs.unlinkSync(tmpFile); } catch { /* noop */ } }
      resolve(result);
    };

    // Hard timeout so a stuck render never leaves an invisible window behind.
    const guard = setTimeout(() => finish({ success: false, message: 'Print timed out' }), 30000);

    win.webContents.once('did-finish-load', async () => {
      const contentHeightPx = await waitForPrintableContent(win);
      setTimeout(() => {
        const printOpts = {
          // Always silent: a dialog from a hidden window is invisible and looks
          // like "nothing happened".
          silent: true,
          printBackground: true,
          copies: options.copies || 1,
          margins: { marginType: 'none' },
        };
        if (options.deviceName) printOpts.deviceName = options.deviceName;
        const measuredReceiptSize = options.docType === 'receipt' && contentHeightPx
          ? {
              width: 80000,
              height: Math.max(50000, Math.min(1000000, Math.ceil(contentHeightPx * 25400 / 96))),
            }
          : null;
        const size = options.pageSize || measuredReceiptSize || PAGE_SIZES[options.docType];
        if (size) printOpts.pageSize = size;

        win.webContents.print(printOpts, (success, failureReason) => {
          clearTimeout(guard);
          const target = options.deviceName || 'the default printer';
          let message = success ? `Sent to ${target}` : failureReason || 'Print failed';
          if (success && options.missing) {
            message = `"${options.missing}" was not found, so this went to ${target}. Check Settings › Desktop & Printers.`;
          }
          finish({ success, message });
        });
      }, options.delay ?? 900);
    });

    win.webContents.on('did-fail-load', (_e, code, desc) => {
      clearTimeout(guard);
      finish({ success: false, message: `Failed to render document (${code} ${desc})` });
    });

    // Load from a real temp file instead of a data: URL — data URLs get an
    // opaque origin, so linked stylesheets/images never load and the page
    // prints blank.
    try {
      tmpFile = path.join(app.getPath('temp'), `pp-print-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
      fs.writeFileSync(tmpFile, html, 'utf8');
      win.loadFile(tmpFile).catch((e) => {
        clearTimeout(guard);
        finish({ success: false, message: String(e) });
      });
    } catch (e) {
      clearTimeout(guard);
      finish({ success: false, message: String(e) });
    }
  });
}

// ---------- direct receipt printing (ESC/POS) ----------
// Drawing the receipt: receipt-render.cjs; the printer commands: escpos.cjs.
const renderReceiptImage = (html) => renderReceipt(html, { BrowserWindow, tempDir: app.getPath('temp'), waitForContent: waitForPrintableContent });

/** Prints a receipt as ESC/POS on `deviceName`; copies are sent one after another. */
async function printReceiptDirect(html, deviceName, { copies = 1, openDrawer = false } = {}) {
  const img = await renderReceiptImage(html);
  for (let i = 0; i < Math.max(1, copies); i++) {
    const job = receiptJob(img.pixels, img.width, img.height, { bgra: true, openDrawer: openDrawer && i === 0 });
    const res = await sendRaw(deviceName, job);
    if (!res.success) return res;
  }
  return { success: true, message: `Sent to ${deviceName}` };
}

// ---------- direct price tags (Zebra ZPL) ----------
// Drawing the tags: tag-render.cjs; the printer commands: zpl.cjs.
async function printTagsDirect(html, deviceName, { widthIn, heightIn, shiftDots = 0 }) {
  const img = await renderTags(html, { BrowserWindow, tempDir: app.getPath('temp'), waitForContent: waitForPrintableContent, widthIn, heightIn });
  const job = tagsJob(img.pixels, img.width, img.height, img.labelHeight, { bgra: true, widthDots: img.width, shiftDots, starts: img.starts });
  if (!job.labels) return { success: false, message: 'The tags drew blank' };
  const res = await sendRaw(deviceName, job.zpl);
  if (!res.success) return res;
  return { success: true, message: `${job.labels} tag${job.labels === 1 ? '' : 's'} sent to ${deviceName}` };
}

// Cash drawer: a tiny blank receipt. The drawer opens when the receipt
// printer's driver is set to "open cash drawer" on print (Epson / Star driver
// setting) — the settings screen explains this.
const DRAWER_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
@page { size: 80mm 1mm; margin: 0; }
body { margin: 0; padding: 0; font-size: 1px; line-height: 1px; }
</style></head><body>&nbsp;</body></html>`;

async function resolvePrinter(sender, saved) {
  return pickPrinter(saved, await listPrinters(sender));
}

function registerIpc() {
  ipcMain.handle('pp:list-printers', async (event) => {
    const printers = await listPrinters(event.sender);
    return printers.map((p) => ({
      name: p.name,
      displayName: p.displayName || p.name,
      isDefault: !!p.isDefault,
      status: p.status,
    }));
  });

  // directReceiptsSupported tells the web app this version can print receipts directly.
  ipcMain.handle('pp:get-settings', () => ({ ...readSettings(), directReceiptsSupported: true, directTagsSupported: true }));

  ipcMain.handle('pp:set-printer', (_e, docType, printerName) => {
    const s = readSettings();
    s.printers = s.printers || {};
    if (printerName) s.printers[docType] = printerName;
    else delete s.printers[docType];
    return writeSettings(s);
  });

  ipcMain.handle('pp:set-option', (_e, key, value) => {
    if (!['kiosk', 'autoLaunch', 'directReceipts', 'drawerWithReceipt', 'directTags', 'tagShiftDots'].includes(key)) return readSettings();
    if (key === 'tagShiftDots') {
      const n = Math.max(-80, Math.min(80, Math.round(Number(value) || 0)));
      writeSettings({ ...readSettings(), tagShiftDots: n });
      return readSettings();
    }
    if (key === 'directReceipts' || key === 'drawerWithReceipt' || key === 'directTags') {
      const s = readSettings();
      s[key] = !!value;
      if ((key === 'directReceipts' || key === 'directTags') && value) warmUp();
      return writeSettings(s);
    }
    if (key === 'kiosk') { setKiosk(!!value); return readSettings(); }
    const s = readSettings();
    s.autoLaunch = !!value;
    try { app.setLoginItemSettings({ openAtLogin: !!value }); } catch { /* noop */ }
    return writeSettings(s);
  });

  ipcMain.handle('pp:print-html', async (event, docType, html, opts = {}) => {
    const s = readSettings();
    const saved = opts.deviceName || (s.printers || {})[docType] || (s.printers || {}).default;
    const { deviceName, missing } = await resolvePrinter(event.sender, saved);
    // Direct printing only on the receipt printer chosen in Settings, never a
    // fallback printer (ESC/POS on an office printer prints gibberish).
    if (docType === 'receipt' && s.directReceipts && deviceName && !missing && !opts.pageSize) {
      try {
        const res = await printReceiptDirect(html, deviceName, {
          copies: opts.copies || 1,
          openDrawer: s.drawerWithReceipt !== false,
        });
        if (res.success) return res;
        console.error('Direct receipt failed, printing normally:', res.message);
      } catch (e) {
        console.error('Direct receipt failed, printing normally:', e);
      }
    }
    // Zebra price tags as ZPL, only on the tag printer chosen in Settings.
    const zt = opts.zebraTag;
    if (docType === 'tag' && s.directTags && deviceName && !missing && zt && Number(zt.widthIn) > 0 && Number(zt.heightIn) > 0) {
      try {
        const res = await printTagsDirect(html, deviceName, {
          widthIn: Math.min(4.1, Number(zt.widthIn)), heightIn: Math.min(6, Number(zt.heightIn)), shiftDots: Number(s.tagShiftDots) || 0,
        });
        if (res.success) return res;
        console.error('Direct tags failed, printing normally:', res.message);
      } catch (e) {
        console.error('Direct tags failed, printing normally:', e);
      }
    }
    return printHtml(html, {
      docType,
      deviceName,
      missing,
      copies: opts.copies,
      delay: opts.delay,
      pageSize: opts.pageSize,
    });
  });

  ipcMain.handle('pp:kick-drawer', async (event) => {
    const s = readSettings();
    const saved = (s.printers || {}).receipt || (s.printers || {}).default;
    const { deviceName, missing } = await resolvePrinter(event.sender, saved);
    if (s.directReceipts && deviceName && !missing) {
      const res = await sendRaw(deviceName, drawerJob());
      if (res.success) return { success: true, message: 'Drawer opened' };
      console.error('Direct drawer pulse failed, using the driver:', res.message);
    }
    return printHtml(DRAWER_HTML, {
      deviceName,
      missing,
      delay: 150,
      pageSize: { width: 80000, height: 10000 },
    });
  });

  ipcMain.handle('pp:app-version', () => app.getVersion());

  ipcMain.handle('pp:check-updates', async (_e, opts = {}) =>
    checkForUpdates({ silent: !!opts.silent })
  );
}

app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.whenReady().then(() => {
  buildMenu();
  registerIpc();
  createWindow();
  startAutoUpdates();
  // Direct receipts: start the printer helper now so the first receipt is quick.
  if (readSettings().directReceipts || readSettings().directTags) warmUp();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
