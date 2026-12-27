'use strict';
const fs = require('fs');
const path = require('path');
const { PRINT_WIDTH_DOTS } = require('./escpos.cjs');

// See escpos.cjs for why. The receipt page is drawn at the printer's own
// resolution: 72 mm of printable width = 576 dots, so the page is zoomed until
// 72 mm is 576 pixels, and the 4 mm unprintable strip on each side of the
// 80 mm paper is left out of the picture.
const MM_TO_CSS_PX = 96 / 25.4;
const RECEIPT_ZOOM = PRINT_WIDTH_DOTS / (72 * MM_TO_CSS_PX);
const RECEIPT_PAGE_PX = Math.round(80 * MM_TO_CSS_PX * RECEIPT_ZOOM);
const RECEIPT_LEFT_PX = Math.round(4 * MM_TO_CSS_PX * RECEIPT_ZOOM);
const TILE_PX = 1200;

/** Draws a receipt page as a picture: { pixels (BGRA), width, height }. */
function renderReceipt(html, { BrowserWindow, tempDir, waitForContent }) {
  // The left shift and end feed are for printing through the page system; a
  // picture is placed exactly and needs neither.
  const clean = String(html)
    .replace(/<style id="pp-receipt-align">[\s\S]*?<\/style>/i, '')
    .replace(/<style id="pp-receipt-feed">[\s\S]*?<\/style>/i, '');
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      show: false,
      width: RECEIPT_PAGE_PX,
      height: TILE_PX,
      useContentSize: true,
      webPreferences: {
        offscreen: true,
        zoomFactor: RECEIPT_ZOOM,
        contextIsolation: true,
        nodeIntegration: false,
        javascript: true,
        webSecurity: false,
      },
    });
    const tmpFile = path.join(tempDir, `pp-receipt-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
    const cleanup = () => {
      try { win.destroy(); } catch { /* noop */ }
      try { fs.unlinkSync(tmpFile); } catch { /* noop */ }
    };
    const guard = setTimeout(() => { cleanup(); reject(new Error('Receipt took too long to draw')); }, 25000);
    win.webContents.once('did-finish-load', async () => {
      try {
        await win.webContents.insertCSS('html,body{background:#fff!important;overflow:hidden!important}::-webkit-scrollbar{display:none}');
        const cssHeight = await waitForContent(win);
        const totalPx = Math.max(1, Math.ceil(cssHeight * RECEIPT_ZOOM));
        const parts = [];
        let rowsDone = 0;
        while (rowsDone < totalPx) {
          const scrolledCss = await win.webContents.executeJavaScript(
            `(async () => { window.scrollTo(0, ${rowsDone / RECEIPT_ZOOM}); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return window.scrollY; })()`,
          );
          const scrolledPx = Math.round(scrolledCss * RECEIPT_ZOOM);
          let image = await win.webContents.capturePage({ x: RECEIPT_LEFT_PX, y: 0, width: PRINT_WIDTH_DOTS, height: TILE_PX });
          const size = image.getSize();
          if (!size.width || !size.height) throw new Error('Receipt drew empty');
          if (size.width !== PRINT_WIDTH_DOTS) image = image.resize({ width: PRINT_WIDTH_DOTS, quality: 'best' });
          const { width, height } = image.getSize();
          const bitmap = image.toBitmap();
          const skip = Math.max(0, rowsDone - scrolledPx);
          const take = Math.min(height - skip, totalPx - rowsDone);
          if (take <= 0) break;
          parts.push(bitmap.subarray(skip * width * 4, (skip + take) * width * 4));
          rowsDone += take;
        }
        clearTimeout(guard);
        const pixels = Buffer.concat(parts);
        cleanup();
        resolve({ pixels, width: PRINT_WIDTH_DOTS, height: pixels.length / (PRINT_WIDTH_DOTS * 4) });
      } catch (e) {
        clearTimeout(guard);
        cleanup();
        reject(e);
      }
    });
    win.webContents.once('did-fail-load', (_e, code, desc) => {
      clearTimeout(guard);
      cleanup();
      reject(new Error(`Failed to draw receipt (${code} ${desc})`));
    });
    fs.writeFileSync(tmpFile, clean, 'utf8');
    win.loadFile(tmpFile).catch(() => { /* did-fail-load reports it */ });
  });
}

module.exports = { renderReceipt, RECEIPT_ZOOM, RECEIPT_PAGE_PX, RECEIPT_LEFT_PX };
