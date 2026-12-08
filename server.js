import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync, existsSync, readdirSync, createReadStream } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './lib/db.js';
import { HttpError, createRouter, securityHeaders, sendJson, readJson, parseCookies } from './lib/http.js';
import { loadSession, isManager, WEB_MAX_MS, auditAccess, CLOSED_AUDIT } from './lib/auth.js';
import { registerReportHoldRoutes } from './lib/report-hold.js';
import { registerConsoleRoutes } from './lib/routes-console.js';
import { registerDeviceRoutes } from './lib/routes-device.js';
import { registerDataRoutes, tidyUploads } from './lib/routes-data.js';
import { registerRecordRoutes } from './lib/routes-records.js';
import { registerReportRoutes } from './lib/routes-report.js';
import { handleMcp } from './lib/mcp.js';
import { registerBillingRoutes } from './lib/routes-billing.js';
import { registerLedgerRoutes } from './lib/routes-ledger.js';
import { migrateCea, watchCea } from './lib/cea.js';

const here = path.dirname(fileURLToPath(import.meta.url));

const dbFile = process.env.DB_FILE || path.join(here, 'data', 'ares.db');
if (process.env.NODE_ENV === 'production' && !process.env.MCP_HANDLE_SECRET) {
  console.warn(new Date().toISOString(), 'MCP_HANDLE_SECRET is not set: Claude plant handles could be worked back to audit codes.');
}
const config = {
  port: Number(process.env.PORT || 8080),
  host: process.env.HOST || '127.0.0.1',
  dbFile,
  filesDir: process.env.FILES_DIR || path.join(path.dirname(dbFile), 'files'),
  // Set both to 1 on the real server, behind HTTPS (e.g. Caddy or Nginx).
  secureCookies: process.env.SECURE_COOKIES === '1',
  trustProxy: process.env.TRUST_PROXY === '1',
  // Web origins of the AR field apps allowed to call the app API from a browser or phone webview.
  // Only routes that need an app (bearer) token answer them; Console cookie routes never do.
  // http://localhost:3000 (an app's dev server) only off the real server; the phones' webviews always.
  appOrigins: (process.env.APP_ORIGINS || `https://localhost,capacitor://localhost${process.env.NODE_ENV === 'production' ? '' : ',http://localhost:3000'}`)
    .split(',').map(o => o.trim()).filter(Boolean),
  // GST Billing site (see lib/routes-billing.js) and the Console address it sends people to.
  billingHost: process.env.BILLING_HOST || 'billing.arenergyservices.in',
  consoleUrl: process.env.CONSOLE_URL || 'https://ops.arenergyservices.in',
  // The report connector on this machine (report_studio_ares), for "Print the PDF" in the Console.
  // Both must be set, the key to the same value as the connector's RS_INTERNAL_KEY.
  reportConnector: { url: (process.env.REPORT_CONNECTOR_URL || '').replace(/\/$/, ''), key: process.env.REPORT_CONNECTOR_KEY || '' },
};

// What the app websites (field apps, Report Studio) may call from their own address.
const APP_API = /^\/api\/(device\/|sync$|files(\/|$)|audits\/[^/]+\/data$|audits\/[^/]+\/report-draft(\/sections\/[^/]+)?$|ai\/(status|bill-read)$|team-cards$)/;

// Exact origins from APP_ORIGINS, plus any https://<name>.arenergyservices.in (where AR app web builds live).
// Nothing deeper, and nothing that merely ends in the name.
function allowedAppOrigin(origin) {
  if (!origin) return false;
  if (config.appOrigins.includes(origin)) return true;
  return /^https:\/\/[a-z0-9-]+\.arenergyservices\.in$/.test(origin);
}

const COOKIE = config.secureCookies ? '__Host-ares' : 'ares';

const PADDLE_TYPES = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.tar': 'application/x-tar' };

export function createServer(db, { filesDir = config.filesDir, reportConnector = config.reportConnector } = {}) {
  const setupCode = crypto.randomBytes(6).toString('hex').toUpperCase();
  const router = createRouter();
  registerConsoleRoutes(router, { setupCode, filesDir });
  registerDeviceRoutes(router);
  registerDataRoutes(router, { filesDir });
  registerRecordRoutes(router, { filesDir });
  registerReportRoutes(router, { connector: reportConnector });
  registerReportHoldRoutes(router, { auditAccess, CLOSED_AUDIT });
  registerLedgerRoutes(router);
  migrateCea(db);
  registerBillingRoutes(router, { consoleCookie: COOKIE, secureCookies: config.secureCookies, billingHost: config.billingHost, consoleUrl: config.consoleUrl });

  const files = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    // Each app's overview at a company, worked out with the apps' own engines (tools/bundle-overview.mjs).
    '/overview.js': ['overview.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    // Energy Ledger (a Console menu): loaded only when it is opened.
    '/ledger.js': ['ledger.js', 'text/javascript; charset=utf-8'],
    '/ledger-calc.js': ['ledger-calc.js', 'text/javascript; charset=utf-8'],
    '/ledger-ocr.js': ['ledger-ocr.js', 'text/javascript; charset=utf-8'],
    '/ledger-xlsx-worker.js': ['ledger-xlsx-worker.js', 'text/javascript; charset=utf-8'],
    '/ledger-factors.json': ['ledger-factors.json', 'application/json; charset=utf-8'],
    '/ledger-tariffs.json': ['ledger-tariffs.json', 'application/json; charset=utf-8'],
    '/vendor/xlsx.full.min.js': ['vendor/xlsx.full.min.js', 'text/javascript; charset=utf-8'],
    // The bill reader runs here, not on a CDN, so it works under this page's security policy:
    // pdf.js for PDFs, and PaddleOCR (tools/bundle-paddle.mjs) for scans and photos: its worker,
    // ONNX Runtime's WebAssembly and the models.
    ...Object.fromEntries(['pdf.min.js', 'pdf.worker.min.js']
      .map(f => [`/vendor/ocr/${f}`, [`vendor/ocr/${f}`, 'text/javascript; charset=utf-8']])),
    ...Object.fromEntries((existsSync(path.join(here, 'public', 'vendor', 'paddle')) ? readdirSync(path.join(here, 'public', 'vendor', 'paddle')) : [])
      .filter(f => PADDLE_TYPES[path.extname(f)])
      .map(f => [`/vendor/paddle/${f}`, [`vendor/paddle/${f}`, PADDLE_TYPES[path.extname(f)]]])),
    '/logo.png': ['logo.png', 'image/png'],
    '/hero.jpg': ['hero.jpg', 'image/jpeg'],
    // Each app's own logo (public/icons/<app code>.png), for cards, the menu and dialogs.
    ...Object.fromEntries(['survey', 'motor', 'heat', 'textile', 'air', 'pump', 'cool', 'xmer', 'light', 'dryer', 'blower', 'power', 'report', 'bills', 'ledger']
      .map(c => [`/icons/${c}.png`, [`icons/${c}.png`, 'image/png']])),
  };

  const server = http.createServer(async (req, res) => {
    securityHeaders(res, config.secureCookies);
    let url = null;
    try {
      // Parsed inside the try: a malformed request line must get a 400, not crash the process.
      try { url = new URL(req.url, 'http://localhost'); } catch { throw new HttpError(400, 'Bad request.'); }
      const ip = (config.trustProxy && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress;

      // The AI report connector (lib/mcp.js): its own token, its own answers.
      if (url.pathname === '/mcp') return await handleMcp(db, req, res, ip);

      if (!url.pathname.startsWith('/api/')) {
        const f = req.method === 'GET' && files[url.pathname];
        if (!f) throw new HttpError(404, 'Not found.');
        // The OCR workers run WebAssembly; only their own files get that permission, never the Console page.
        if (url.pathname.startsWith('/vendor/ocr/') || url.pathname.startsWith('/vendor/paddle/')) {
          res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' data: blob:; worker-src 'self' blob:");
        }
        res.writeHead(200, { 'Content-Type': f[1], 'Cache-Control': url.pathname.startsWith('/vendor/') ? 'public, max-age=86400' : 'no-cache' });
        // The reader's models and runtime are tens of megabytes: streamed, not read into memory per request.
        if (url.pathname.startsWith('/vendor/paddle/')) return createReadStream(path.join(here, 'public', f[0])).on('error', () => res.destroy()).pipe(res);
        return res.end(readFileSync(path.join(here, 'public', f[0])));
      }

      // Vary: Origin on every app route, allowed or not: the Console and the apps share one browser
      // cache (same site), and without it a picture the Console page fetched for itself was
      // handed to Report Studio or an app from the cache, without the CORS header, and then blocked.
      if (APP_API.test(url.pathname)) res.setHeader('Vary', 'Origin');
      if (APP_API.test(url.pathname) && allowedAppOrigin(req.headers.origin)) {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-ARES-App',
            'Access-Control-Max-Age': '600',
          });
          return res.end();
        }
      }

      const match = router.match(req.method, url.pathname);
      if (!match) throw new HttpError(404, 'Not found.');
      const opts = match.opts;
      const ctx = {
        db, req, res, ip, params: match.params, query: url.searchParams,
        body: () => readJson(req, opts.bodyLimit || 256 * 1024),
        setSessionCookie: token => res.setHeader('Set-Cookie',
          `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${WEB_MAX_MS / 1000}${config.secureCookies ? '; Secure' : ''}`),
        clearSessionCookie: () => res.setHeader('Set-Cookie',
          `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${config.secureCookies ? '; Secure' : ''}`),
      };

      const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      // The live-update stream re-checks the session it was opened with (lib/events.js).
      ctx.sessionToken = bearer || parseCookies(req.headers.cookie)[COOKIE] || null;
      const deviceAuth = () => {
        const a = loadSession(db, bearer, 'device');
        if (!a) throw new HttpError(401, 'Please sign in again.', 'signed_out');
        // The AI report connector's sign-in reaches only the routes made for it (opts.ai); each of
        // those then serves only audits whose AI access is on.
        if (a.session.ai && !opts.ai) throw new HttpError(403, 'Not available to the AI report connector.', 'ai_session');
        return { ...a, via: 'device' };
      };
      const consoleAuth = () => {
        // Console: cookie session for Super Admin / Head only. Automatic refreshes send
        // X-ARES-Background and do not count as activity for the 30-minute idle timeout.
        if (req.method !== 'GET') checkSameOrigin(req);
        const a = loadSession(db, parseCookies(req.headers.cookie)[COOKIE], 'web', { touch: req.headers['x-ares-background'] !== '1' && !opts.background });
        // A GST Billing session (app 'bills') is not a Console session.
        if (!a || a.session.app) throw new HttpError(401, 'Please sign in.', 'signed_out');
        if (!isManager(a.user)) throw new HttpError(403, 'Not allowed.');
        if (a.user.must_change_pw && !opts.allowPasswordChange) {
          throw new HttpError(403, 'Please set your own password first.', 'password_change_required');
        }
        return { ...a, via: 'web' };
      };

      if (opts.device) ctx.auth = deviceAuth();
      else if (opts.auth === 'either') {
        ctx.auth = bearer ? deviceAuth() : consoleAuth();
        if (ctx.auth.user.must_change_pw) throw new HttpError(403, 'Please set your own password first.', 'password_change_required');
      }
      else if (!opts.public) ctx.auth = consoleAuth();
      else if (req.method !== 'GET' && !url.pathname.startsWith('/api/device/')) checkSameOrigin(req);

      const out = await match.handler(ctx);
      if (!res.headersSent) sendJson(res, 200, out ?? { ok: true });
    } catch (err) {
      if (res.headersSent) return res.end();
      const api = url ? url.pathname.startsWith('/api/') : true;
      if (err instanceof HttpError) {
        if (err.status === 404 && !api) {
          res.writeHead(404, { 'Content-Type': 'text/plain' });
          return res.end('Not found');
        }
        return sendJson(res, err.status, { ...(err.extra || {}), error: err.message, code: err.code });
      }
      console.error(new Date().toISOString(), req.method, url?.pathname, err);
      sendJson(res, 500, { error: 'Something went wrong on the server.' });
    }
  });
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
  });

  return { server, setupCode };
}

// Console requests must come from the console itself (blocks cross-site form posts).
function checkSameOrigin(req) {
  if (req.headers['x-ares'] !== '1') throw new HttpError(403, 'Request blocked.');
  const origin = req.headers.origin;
  if (!origin) return;
  let host;
  try { host = new URL(origin).host; } catch { throw new HttpError(403, 'Request blocked.'); }
  if (host !== req.headers.host) throw new HttpError(403, 'Request blocked.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Log and keep serving rather than letting one stray promise take the whole service down.
  process.on('unhandledRejection', err => console.error(new Date().toISOString(), 'unhandled rejection', err));
  const db = openDb(config.dbFile);
  const { server, setupCode } = createServer(db);
  // Every hour: expired sessions; connector tokens ended more than 90 days ago; connector calls older
  // than a year; uploads left unfinished for a week (with their partial files).
  setInterval(() => {
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM mcp_tokens WHERE COALESCE(revoked_at, expires_at) < ?').run(now - 90 * 864e5);
    db.prepare('DELETE FROM mcp_log WHERE at < ?').run(now - 365 * 864e5);
    try { tidyUploads(db, config.filesDir, now); } catch (e) { console.error(new Date().toISOString(), 'upload tidy-up', e); }
  }, 3600000).unref();
  watchCea(db);
  server.listen(config.port, config.host, () => {
    console.log(`ARES Console running at http://${config.host === '0.0.0.0' ? 'localhost' : config.host}:${config.port}`);
    if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
      console.log('\nFirst run: no accounts yet. Open the Console and create the Super Admin.');
      console.log(`One-time setup code: ${setupCode}\n`);
    }
  });
}
