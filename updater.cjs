// Update check for the PerfectPOS desktop wrapper.
// The POS itself loads from the web, so it is always current. This only checks
// whether a newer wrapper (printing, drawer, window) has been published on
// GitHub Releases, and offers the download page.
const { app, dialog, shell, BrowserWindow } = require('electron');
const https = require('https');
const { isNewer } = require('./lib.cjs');

const RELEASES_REPO = process.env.PERFECTPOS_RELEASES_REPO || 'MassMobileApps/perfectpos-desktop';
const LATEST_API = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`;
const DOWNLOAD_PAGE = 'https://www.perfectpos.store/download';

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000; // every 6 hours
let lastPromptedVersion = null;
let timer = null;

function fetchJson(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: {
        'user-agent': `PerfectPOS-Desktop/${app.getVersion()}`,
        accept: 'application/vnd.github+json',
      },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 3) {
        res.resume();
        return resolve(fetchJson(res.headers.location, redirects + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error('HTTP ' + res.statusCode));
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function checkForUpdates({ silent = true } = {}) {
  let release;
  try {
    release = await fetchJson(LATEST_API);
  } catch (e) {
    const error = String(e && e.message ? e.message : e);
    if (!silent) {
      dialog.showMessageBox({
        type: 'warning',
        title: 'Update check failed',
        message: 'Could not reach the update server. Check the internet connection and try again.',
        detail: error,
        buttons: ['OK'],
      });
    }
    return { ok: false, error };
  }

  const current = app.getVersion();
  const latest = String(release.tag_name || '').replace(/^v/i, '');
  const available = !!latest && isNewer(latest, current);

  if (!available) {
    if (!silent) {
      dialog.showMessageBox({
        type: 'info',
        title: 'You are up to date',
        message: `PerfectPOS ${current} is the latest version.`,
        buttons: ['OK'],
      });
    }
    return { ok: true, available: false, current, latest };
  }

  // Ask once per version per session, not every six hours.
  if (silent && lastPromptedVersion === latest) {
    return { ok: true, available: true, current, latest, prompted: false };
  }
  lastPromptedVersion = latest;

  const win = BrowserWindow.getAllWindows()[0] || null;
  const opts = {
    type: 'info',
    title: 'Update available',
    message: `PerfectPOS ${latest} is available (you have ${current}).`,
    detail: 'Download it and run it — it installs over this version. Your sign-in and printer settings are kept.',
    buttons: ['Download now', 'Later'],
    defaultId: 0,
    cancelId: 1,
  };
  const { response } = win
    ? await dialog.showMessageBox(win, opts)
    : await dialog.showMessageBox(opts);

  if (response === 0) shell.openExternal(DOWNLOAD_PAGE);

  return { ok: true, available: true, current, latest, prompted: true };
}

function startAutoUpdates() {
  // First check shortly after launch so it never blocks startup.
  setTimeout(() => { checkForUpdates({ silent: true }); }, 20000);
  if (timer) clearInterval(timer);
  timer = setInterval(() => { checkForUpdates({ silent: true }); }, CHECK_INTERVAL_MS);
}

module.exports = { checkForUpdates, startAutoUpdates, DOWNLOAD_PAGE, RELEASES_REPO };
