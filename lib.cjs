// Plain helpers with no Electron dependency, so they can be unit tested with
// `node --test`.

const APP_HOSTS = ['perfectpos.store'];

function isAppUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') return true;
    return APP_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch {
    return false;
  }
}

/**
 * What to do with window.open(url):
 *  - 'app'      open inside PerfectPOS (print windows, blob PDFs, our own pages)
 *  - 'external' hand to the system browser / mail client
 *  - 'block'    anything else (file:, javascript:, custom schemes)
 */
function classifyOpenUrl(url) {
  const raw = String(url || '').trim();
  if (raw === '' || raw === 'about:blank' || raw.startsWith('blob:') || raw.startsWith('data:application/pdf')) return 'app';
  if (isAppUrl(raw)) return 'app';
  if (/^(https?|mailto|tel|sms):/i.test(raw)) return 'external';
  return 'block';
}

function parseVersion(v) {
  return String(v || '0')
    .trim()
    .replace(/^v/i, '')
    .split(/[.\-+]/)
    .slice(0, 3)
    .map((n) => parseInt(n, 10) || 0);
}

function isNewer(remote, current) {
  const a = parseVersion(remote);
  const b = parseVersion(current);
  for (let i = 0; i < 3; i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return false;
}

/**
 * Pick the printer for a document. A saved printer that has since been renamed
 * or removed falls back to the system default instead of failing silently.
 */
function pickPrinter(saved, printers) {
  const list = Array.isArray(printers) ? printers : [];
  if (saved && list.some((p) => p.name === saved)) return { deviceName: saved, missing: null };
  const fallback = list.find((p) => p.isDefault);
  return { deviceName: fallback ? fallback.name : undefined, missing: saved || null };
}

module.exports = { isAppUrl, classifyOpenUrl, parseVersion, isNewer, pickPrinter };
