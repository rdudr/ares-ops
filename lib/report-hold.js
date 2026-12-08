// Report Studio, one company at a time:
//
// 1. One person on a report. Opening a company's report in Report Studio takes its lock; Report Studio renews it
//    every minute while the tab is open. Anyone else who opens the report is told who has it and
//    can only read it until that person signs out. A lock not renewed for LOCK_STALE_MS (tab closed,
//    computer asleep) is free again. Saves of the report from anyone but the holder are refused.
//
// 2. Mark data complete (Report Studio on the desktop website only). Every app's data for the company is
//    marked ready (lib/ready.js keeps that exact copy for the report) and the company is "held": the
//    field apps can still read it, but nothing they send for it is stored until it is unmarked.
//    Only the person holding the report lock marks or unmarks.
import { fail } from './http.js';
import { logActivity } from './db.js';
import { publish } from './events.js';
import { READY_APPS, readiness, markReady } from './ready.js';

export const LOCK_STALE_MS = 3 * 60 * 1000;
export const REPORT_APP = 'report';

const userName = (db, id) => (id && db.prepare('SELECT name FROM users WHERE id = ?').get(id)?.name) || 'Somebody';

/** The live lock on a company's report, or null (a stale one counts as none). */
export function reportLock(db, auditId, now = Date.now()) {
  const l = db.prepare('SELECT l.*, u.name FROM report_locks l JOIN users u ON u.id = l.user_id WHERE l.audit_id = ?').get(String(auditId || ''));
  if (!l || now - l.seen_at > LOCK_STALE_MS) return null;
  return l;
}

const publicLock = (l, sessionHash) => l ? {
  name: l.name, user_id: l.user_id, since: l.since, seen_at: l.seen_at, mine: l.session_hash === sessionHash,
} : null;

/**
 * Take, or renew, the lock for this sign-in. The same sign-in renews; the same person on the same
 * browser (a reload or a new tab after signing in again) takes it over; anyone else is refused.
 * Returns { ok, lock } or { ok: false, holder }.
 */
export function takeReportLock(db, { auditId, user, sessionHash, deviceId, now = Date.now() }) {
  const cur = reportLock(db, auditId, now);
  const sameBrowser = cur && cur.user_id === user.id && deviceId && cur.device_id === deviceId;
  if (cur && cur.session_hash !== sessionHash && !sameBrowser) return { ok: false, holder: publicLock(cur, sessionHash) };
  const since = cur && cur.session_hash === sessionHash ? cur.since : now;
  db.prepare(`INSERT INTO report_locks (audit_id, user_id, session_hash, device_id, since, seen_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (audit_id) DO UPDATE SET user_id = excluded.user_id, session_hash = excluded.session_hash,
      device_id = excluded.device_id, since = excluded.since, seen_at = excluded.seen_at`)
    .run(String(auditId), user.id, sessionHash, deviceId || null, since, now);
  if (!cur || cur.session_hash !== sessionHash) logActivity(db, { userId: user.id, action: 'report.lock', target: String(auditId) });
  return { ok: true, lock: publicLock({ name: user.name, user_id: user.id, since, seen_at: now, session_hash: sessionHash }, sessionHash) };
}

/** Let go of a report this sign-in holds (signing out, switching company). */
export function releaseReportLock(db, { auditId, sessionHash, userId = null }) {
  const r = db.prepare('DELETE FROM report_locks WHERE audit_id = ? AND session_hash = ?').run(String(auditId || ''), sessionHash);
  if (r.changes) {
    logActivity(db, { userId, action: 'report.unlock', target: String(auditId) });
    publish(db, { audit_id: String(auditId), app: REPORT_APP, what: 'lock' });
  }
  return r.changes > 0;
}

/** Every report a sign-in holds, let go when it signs out. */
export function releaseSessionLocks(db, sessionHash) {
  const held = db.prepare('SELECT audit_id FROM report_locks WHERE session_hash = ?').all(sessionHash);
  db.prepare('DELETE FROM report_locks WHERE session_hash = ?').run(sessionHash);
  for (const h of held) publish(db, { audit_id: h.audit_id, app: REPORT_APP, what: 'lock' });
  return held.length;
}

/** Why a report save from this sign-in must be refused, or null. */
export function reportSaveRefusal(db, auditId, sessionHash) {
  const l = reportLock(db, auditId);
  if (!l || l.session_hash === sessionHash) return null;
  return `${l.name} is editing this report now. Ask ${l.name} to save and sign out of Report Studio, then press Refresh.`;
}

/** { at, by, by_name } when the company's data is held for the report, else null. */
export function dataHeld(db, auditOrId) {
  const a = typeof auditOrId === 'object' && auditOrId ? auditOrId
    : db.prepare('SELECT data_held_at, data_held_by FROM audits WHERE id = ?').get(String(auditOrId || ''));
  if (!a || !a.data_held_at) return null;
  return { at: a.data_held_at, by: a.data_held_by, by_name: userName(db, a.data_held_by) };
}

const day = t => new Date(t + 5.5 * 3600e3).toISOString().slice(0, 10).split('-').reverse().join('-');

/** The message a field app shows for a save it cannot make while the data is held. */
export function heldMessage(held) {
  return `This company's data was marked complete in Report Studio by ${held.by_name} on ${day(held.at)}. It can be read here but not changed or added to. To change it, ask the report owner to unmark it on the Report Studio website.`;
}

/** Mark data complete (true) or unmark (false). The caller holds the report lock. */
export function setDataComplete(db, { audit, user, complete, ip = null }) {
  const now = Date.now();
  if (complete) {
    const apps = Object.entries(readiness(db, audit.id)).filter(([app, r]) => READY_APPS.has(app) && r.records > 0).map(([app]) => app);
    for (const app of apps) markReady(db, { auditId: audit.id, app, userId: user.id, note: 'Marked data complete in Report Studio', ip });
    db.prepare('UPDATE audits SET data_held_at = ?, data_held_by = ? WHERE id = ?').run(now, user.id, audit.id);
    logActivity(db, { userId: user.id, action: 'data.complete', target: audit.id, detail: apps.join(', ') || 'no app data', ip });
  } else {
    db.prepare('UPDATE audits SET data_held_at = NULL, data_held_by = NULL WHERE id = ?').run(audit.id);
    logActivity(db, { userId: user.id, action: 'data.unmarked', target: audit.id, ip });
  }
  publish(db, { audit_id: audit.id, what: 'held' });
  return dataHeld(db, audit.id);
}

/** Routes Report Studio calls (device sign-in, app "report"). */
export function registerReportHoldRoutes(router, { auditAccess, CLOSED_AUDIT }) {
  const forPostman = auth => {
    if (auth.session.kind !== 'device' || auth.session.app !== REPORT_APP) fail(403, 'Only Report Studio on the desktop website does this.');
    if (auth.user.must_change_pw) fail(403, 'Please set your own password first.', 'password_change_required');
  };
  const audit = (db, auth, id) => auditAccess(db, auth.user, id) || fail(404, 'Audit not found.');
  const state = (db, a, sessionHash) => ({ lock: publicLock(reportLock(db, a.id), sessionHash), held: dataHeld(db, a.id) });

  router.add('GET', '/api/device/report-lock/:audit', ({ db, auth, params }) => {
    forPostman(auth);
    return state(db, audit(db, auth, params.audit), auth.tokenHash);
  }, { device: true });

  // Take or renew (Report Studio calls this on opening a company and then every minute).
  router.add('POST', '/api/device/report-lock/:audit', ({ db, auth, params }) => {
    forPostman(auth);
    const a = audit(db, auth, params.audit);
    const r = takeReportLock(db, { auditId: a.id, user: auth.user, sessionHash: auth.tokenHash, deviceId: auth.session.device_id });
    if (!r.ok) fail(409, `${r.holder.name} is editing this report. Ask ${r.holder.name} to save and sign out of Report Studio, then press Refresh.`, 'report_locked', { holder: r.holder });
    return state(db, a, auth.tokenHash);
  }, { device: true });

  router.add('DELETE', '/api/device/report-lock/:audit', ({ db, auth, params }) => {
    forPostman(auth);
    const a = audit(db, auth, params.audit);
    releaseReportLock(db, { auditId: a.id, sessionHash: auth.tokenHash, userId: auth.user.id });
    return { ok: true };
  }, { device: true });

  // Body: { complete: true | false }.
  router.add('POST', '/api/device/data-complete/:audit', async ({ db, body, auth, params, ip }) => {
    forPostman(auth);
    const b = await body();
    const a = audit(db, auth, params.audit);
    if (CLOSED_AUDIT.has(a.status)) fail(409, 'This audit is finalised.');
    const l = reportLock(db, a.id);
    if (!l || l.session_hash !== auth.tokenHash) fail(409, 'Open the report for editing first: only the person working on it marks the data complete.', 'not_lock_holder');
    const held = setDataComplete(db, { audit: a, user: auth.user, complete: b.complete !== false, ip });
    return { ok: true, held, readiness: readiness(db, a.id) };
  }, { device: true });
}
