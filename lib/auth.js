import { HttpError, fail } from './http.js';
import { verifyPassword, dummyVerify, newToken, hashToken } from './security.js';
import { logActivity } from './db.js';
import { TEAM_WIDE_ACCESS } from './apps.js';

export const WEB_IDLE_MS = 30 * 60 * 1000;          // console logs out after 30 min idle
export const WEB_MAX_MS = 12 * 60 * 60 * 1000;      // and after 12 h at most
export const DEVICE_MAX_MS = 7 * 24 * 60 * 60 * 1000; // field apps sign in again weekly
// The AI report connector's sign-in lives AI_SESSION_DAYS from its last use (default: same as an app).
// A longer value is for a server where people connect their AI once and keep it connected.
export const aiSessionMs = () => {
  const d = Number(process.env.AI_SESSION_DAYS);
  return Number.isFinite(d) && d > 0 ? Math.min(d, 730) * 24 * 60 * 60 * 1000 : DEVICE_MAX_MS;
};
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;

// Wrong-password lockouts are kept per account *and* address, in memory. Someone guessing from one
// address locks only that address out of that account, so they can never lock the real owner
// (e.g. the Super Admin) out from everywhere. The per-address request limit sits on top of this.
const failures = new Map(); // `${userId}|${ip}` -> { n, until }

// Failed sign-ins per address (any account). Successful sign-ins do not count, so a whole team
// behind one office or mobile network is never blocked for logging in normally.
const IP_MAX_FAILS = 30;
const IP_WINDOW_MS = 10 * 60 * 1000;
const ipFailures = new Map(); // ip -> [timestamps]

// An IPv6 address counts by its /64 (one home or phone network has billions of them).
export function ipKey(ip) {
  const a = String(ip || '').replace(/^::ffff:/, '');
  return a.includes(':') ? a.split(':').slice(0, 4).join(':') + '::/64' : a;
}

// Failed sign-ins per account from every address together: past this many in an hour, each further
// attempt on that account waits a few seconds first. It slows a guesser who keeps changing addresses
// without ever locking the real owner out.
const ACCOUNT_SLOW_AFTER = 20;
const accountFailures = new Map(); // account -> [timestamps]
function accountFails(acc, now, add = false) {
  const list = (accountFailures.get(acc) || []).filter(t => now - t < 3600e3);
  if (add) list.push(now);
  if (list.length) accountFailures.set(acc, list); else accountFailures.delete(acc);
  if (accountFailures.size > 50000) for (const k of accountFailures.keys()) accountFails(k, now);
  return list.length;
}
const pause = ms => new Promise(r => setTimeout(r, ms));

function recentIpFailures(ip, now) {
  const list = (ipFailures.get(ip) || []).filter(t => now - t < IP_WINDOW_MS);
  if (list.length) ipFailures.set(ip, list); else ipFailures.delete(ip);
  return list;
}

function noteIpFailure(ip, now) {
  const list = recentIpFailures(ip, now);
  list.push(now);
  ipFailures.set(ip, list);
  if (ipFailures.size > 50000) for (const k of ipFailures.keys()) recentIpFailures(k, now);
}

export function clearLockouts(userId) {
  for (const key of failures.keys()) if (key.startsWith(`${userId}|`)) failures.delete(key);
}

export function isLockedOut(userId) {
  const now = Date.now();
  for (const [key, f] of failures) if (key.startsWith(`${userId}|`) && f.until > now) return true;
  return false;
}

// "Current password" when changing it: a stolen session must not be a free password guesser.
const currentFails = new Map(); // userId -> [timestamps]
export async function checkCurrentPassword(user, password) {
  const now = Date.now();
  const list = (currentFails.get(user.id) || []).filter(t => now - t < LOCK_MS);
  if (list.length >= MAX_FAILS) fail(429, 'Too many wrong attempts. Try again in a few minutes.');
  if (await verifyPassword(String(password || ''), user.pw_hash)) { currentFails.delete(user.id); return; }
  list.push(now); currentFails.set(user.id, list);
  fail(400, 'Current password is not correct.');
}

export const STATUS_MESSAGE = {
  hold: 'Your access is on hold. Please contact your admin.',
  revoked: 'Your access has been removed. Please contact your admin.',
};

// Checks login ID + password and the account's lock and status.
// Returns the user row. Throws HttpError with a safe message otherwise.
export async function checkCredentials(db, loginId, password, ip) {
  ip = ipKey(ip);
  if (recentIpFailures(ip, Date.now()).length >= IP_MAX_FAILS) fail(429, 'Too many failed attempts from this network. Wait a few minutes.');
  const typed = String(loginId || '').trim();
  const user = db.prepare('SELECT * FROM users WHERE login_id = ?').get(typed);
  // Unknown and known Login IDs answer the same way (also when "locked"), so guessing cannot tell them apart.
  const acc = user ? user.id : `?${typed.toLowerCase().slice(0, 64)}`;
  if (accountFails(acc, Date.now()) >= ACCOUNT_SLOW_AFTER) await pause(3000);
  if (!user) {
    const key = `${acc}|${ip}`, f = failures.get(key), now = Date.now();
    if (f && f.until > now) { const mins = Math.ceil((f.until - now) / 60000); fail(423, `Too many wrong attempts. Try again in ${mins} minute${mins > 1 ? 's' : ''}.`); }
    await dummyVerify(String(password || ''));
    noteIpFailure(ip, now);
    accountFails(acc, now, true);
    const n = (f && f.until <= now && f.until ? 0 : f?.n || 0) + 1;
    failures.set(key, { n: n >= MAX_FAILS ? 0 : n, until: n >= MAX_FAILS ? now + LOCK_MS : 0 });
    // What was typed is not logged: people often type their password into the Login ID box.
    logActivity(db, { action: 'login.failed', detail: 'unknown login ID', ip });
    fail(401, 'Login ID or password is incorrect.');
  }
  const now = Date.now();
  const key = `${user.id}|${ip}`;
  const f = failures.get(key);
  if (f && f.until > now) {
    const mins = Math.ceil((f.until - now) / 60000);
    fail(423, `Too many wrong attempts. Try again in ${mins} minute${mins > 1 ? 's' : ''}.`);
  }
  const ok = await verifyPassword(String(password || ''), user.pw_hash);
  if (!ok) {
    noteIpFailure(ip, now);
    accountFails(acc, now, true);
    const n = (f && f.until <= now && f.until ? 0 : f?.n || 0) + 1;
    const locked = n >= MAX_FAILS;
    failures.set(key, { n: locked ? 0 : n, until: locked ? now + LOCK_MS : 0 });
    if (failures.size > 50000) for (const [k, v] of failures) if (!v.until || v.until < now) failures.delete(k);
    logActivity(db, { userId: user.id, action: locked ? 'login.locked' : 'login.failed', ip });
    fail(401, 'Login ID or password is incorrect.');
  }
  failures.delete(key);
  if (user.status !== 'active') {
    logActivity(db, { userId: user.id, action: 'login.refused', detail: `status ${user.status}`, ip });
    fail(403, STATUS_MESSAGE[user.status], `status_${user.status}`);
  }
  db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now, user.id);
  return user;
}

// ai: a sign-in made by the AI report connector. It can never be widened afterwards: server.js lets
// it reach only the routes marked for it, and those serve only audits whose AI access is on.
export function createSession(db, user, { kind, app = null, deviceId = null, ai = false }) {
  const token = newToken();
  const now = Date.now();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, kind, app, device_id, created_at, last_seen_at, expires_at, ai)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(hashToken(token), user.id, kind, app, deviceId, now, now, now + (kind === 'web' ? WEB_MAX_MS : ai ? aiSessionMs() : DEVICE_MAX_MS), ai ? 1 : 0);
  return token;
}

/** True for a call made with the AI report connector's sign-in. */
export const isAi = auth => !!(auth && auth.via === 'device' && auth.session && auth.session.ai);

// Loads the session for a token and re-checks everything that can be revoked:
// expiry, idle time, user status and (for apps) app access.
// touch=false (automatic background refreshes) checks the session without extending its idle time.
export function loadSession(db, token, kind, { touch = true } = {}) {
  if (!token) return null;
  const h = hashToken(token);
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ? AND kind = ?').get(h, kind);
  if (!s) return null;
  const now = Date.now();
  const idle = kind === 'web' && now - s.last_seen_at > WEB_IDLE_MS;
  if (s.expires_at < now || idle) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h);
    return null;
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
  if (!user || user.status !== 'active') {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h);
    if (!user) return null;
    logActivity(db, { userId: user.id, action: 'access.refused', target: s.app, detail: `status ${user.status}` });
    throw new HttpError(403, STATUS_MESSAGE[user.status], `status_${user.status}`);
  }
  if (kind === 'device' && !hasApp(db, user, s.app)) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(h);
    logActivity(db, { userId: user.id, action: 'access.refused', target: s.app, detail: 'app access removed' });
    throw new HttpError(403, 'You no longer have access to this app.', 'app_revoked');
  }
  if (touch) db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?').run(now, h);
  // The report connector's sign-in lasts a week from its last use, so people are not asked to
  // reconnect every week while they write. Field apps still sign in again weekly.
  if (touch && kind === 'device' && s.app === 'report') db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(now + (s.ai ? aiSessionMs() : DEVICE_MAX_MS), h);
  return { session: s, user, tokenHash: h };
}

export function hasApp(db, user, app) {
  // With TEAM_WIDE_ACCESS every active person uses every app. AR gives apps one by one. A person's
  // status (active / on hold) is still checked on every call by loadSession.
  if (TEAM_WIDE_ACCESS) return true;
  if (user.role === 'super_admin') return true;
  return !!db.prepare('SELECT 1 FROM app_access WHERE user_id = ? AND app = ?').get(user.id, app);
}

// Ends a person's sessions. With webOnly, app sessions are left in place on purpose: the next
// time that phone calls, loadSession refuses it with the reason ("on hold", "app removed"),
// logs the attempt and only then deletes it.
export function endUserSessions(db, userId, { webOnly = false } = {}) {
  if (webOnly) db.prepare("DELETE FROM sessions WHERE user_id = ? AND kind = 'web'").run(userId);
  else db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

import { scopeOf, seesAudit } from './scope.js';

export const isManager = u => u.role === 'super_admin' || u.role === 'head';

// Audits a person may see and add data to.
export function canUseAudit(db, user, auditId) {
  return !!auditAccess(db, user, auditId);
}

export const CLOSED_AUDIT = new Set(['published', 'archived']);

// The audit row if this person may use it (Super Admin: any; Admin: the audits of their apps, see
// lib/scope.js; others: assigned ones), else null.
export function auditAccess(db, user, auditId) {
  const audit = db.prepare('SELECT * FROM audits WHERE id = ?').get(String(auditId || ''));
  if (!audit) return null;
  if (user.role === 'super_admin') return audit;
  if (user.role === 'head') return seesAudit(scopeOf(db, user), audit.id) ? audit : null;
  return db.prepare('SELECT 1 FROM assignments WHERE user_id = ? AND audit_id = ?').get(user.id, audit.id) ? audit : null;
}
