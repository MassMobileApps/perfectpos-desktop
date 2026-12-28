'use strict';
const fs = require('fs');
const path = require('path');
const { ZEBRA_DPI } = require('./zpl.cjs');

// Price tags are stacked one under the other on screen (each .tag is exactly
// one label tall), drawn at the printer's resolution and cut into labels.
const CSS_PX_PER_INCH = 96;
const TILE_PX = 1200;

/** Draws the tag page: { pixels (BGRA), width, height, labelHeight } in printer dots. */
function renderTags(html, { BrowserWindow, tempDir, waitForContent, widthIn, heightIn, dpi = ZEBRA_DPI }) {
  const zoom = dpi / CSS_PX_PER_INCH;
  const widthDots = Math.round(widthIn * dpi);
  const labelHeight = Math.round(heightIn * dpi);
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({
      show: false,
      width: widthDots,
      height: TILE_PX,
      useContentSize: true,
      webPreferences: { offscreen: true, zoomFactor: zoom, contextIsolation: true, nodeIntegration: false, javascript: true, webSecurity: false },
    });
    const tmpFile = path.join(tempDir, `pp-tags-${Date.now()}-${Math.random().toString(36).slice(2)}.html`);
    const cleanup = () => {
      try { win.destroy(); } catch { /* noop */ }
      try { fs.unlinkSync(tmpFile); } catch { /* noop */ }
    };
    const guard = setTimeout(() => { cleanup(); reject(new Error('Tags took too long to draw')); }, 45000);
    win.webContents.once('did-finish-load', async () => {
      try {
        // Screen layout: no gaps between tags, white paper, no scrollbars.
        await win.webContents.insertCSS('html,body{background:#fff!important;overflow:hidden!important;height:auto!important}::-webkit-scrollbar{display:none}.tag{margin:0!important}');
        const cssHeight = await waitForContent(win);
        // Where each tag starts (labels are 1.3in in CSS, 263.9 dots: slicing
        // by a fixed row count would drift by a dot every ten tags).
        const tops = await win.webContents.executeJavaScript(
          `Array.from(document.querySelectorAll('.tag, .s-tag')).filter((el) => !el.parentElement.closest('.tag, .s-tag')).map((el) => el.getBoundingClientRect().top + window.scrollY)`,
        );
        const total = Math.max(labelHeight, Math.ceil(Math.ceil(cssHeight * zoom) / labelHeight) * labelHeight + labelHeight);
        const parts = [];
        let done = 0;
        while (done < total) {
          const scrolledCss = await win.webContents.executeJavaScript(
            `(async () => { window.scrollTo(0, ${done / zoom}); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return window.scrollY; })()`,
          );
          const scrolled = Math.round(scrolledCss * zoom);
          let image = await win.webContents.capturePage({ x: 0, y: 0, width: widthDots, height: TILE_PX });
          if (image.getSize().width !== widthDots) image = image.resize({ width: widthDots, quality: 'best' });
          const { width, height } = image.getSize();
          if (!width || !height) throw new Error('Tags drew empty');
          const bitmap = image.toBitmap();
          const skip = Math.max(0, done - scrolled);
          const take = Math.min(height - skip, total - done);
          if (take <= 0) break;
          parts.push(bitmap.subarray(skip * width * 4, (skip + take) * width * 4));
          done += take;
        }
        clearTimeout(guard);
        let pixels = Buffer.concat(parts);
        // Pad a short last label with white.
        const want = total * widthDots * 4;
        if (pixels.length < want) pixels = Buffer.concat([pixels, Buffer.alloc(want - pixels.length, 255)]);
        cleanup();
        const starts = Array.isArray(tops) && tops.length
          ? tops.map((t) => Math.round(Number(t) * zoom)).filter((y) => y >= 0 && y < total).sort((a, b) => a - b)
          : null;
        resolve({ pixels, width: widthDots, height: total, labelHeight, starts });
      } catch (e) {
        clearTimeout(guard);
        cleanup();
        reject(e);
      }
    });
    win.webContents.once('did-fail-load', (_e, code, desc) => {
      clearTimeout(guard);
      cleanup();
      reject(new Error(`Failed to draw tags (${code} ${desc})`));
    });
    fs.writeFileSync(tmpFile, String(html), 'utf8');
    win.loadFile(tmpFile).catch(() => { /* did-fail-load reports it */ });
  });
}

module.exports = { renderTags };
