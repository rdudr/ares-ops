// Ready for report: the engineer says an app's part of an audit is final (from the app, or a lead
// from the Console). The Console keeps the version of every record of that app at that moment, so:
//   - Report Studio can read exactly that frozen copy ("Ready data only"), however the app changes later;
//   - a record saved, added or removed afterwards turns the status into "Changed after ready";
//   - Finalise needs every app that holds data to be ready (or a lead's written reason, logged).
// Nothing here changes a record: it only remembers versions and reads old ones from record_versions.
import { fail } from './http.js';
import { APPS } from './apps.js';
import { logActivity } from './db.js';
import { publish } from './events.js';

/** Apps whose part can be marked ready: the field tools and the AI-PQA analyser. */
export const READY_APPS = new Set(APPS.filter(a => a.field || a.code === 'power').map(a => a.code));
const appName = code => APPS.find(a => a.code === code)?.name || code;

/** {record id: version} of one app's records in an audit, now. */
function currentVersions(db, auditId, app) {
  const out = {};
  for (const r of db.prepare('SELECT id, version FROM records WHERE audit_id = ? AND app = ?').all(auditId, app)) out[r.id] = r.version;
  return out;
}

/** Records with data (not deleted, not only the company profile), per app. */
function appsWithData(db, auditId) {
  const rows = db.prepare(`SELECT app, COUNT(*) AS n FROM records WHERE audit_id = ? AND kind != 'company_profile'
    AND COALESCE(json_extract(payload, '$._deleted'), 0) = 0 GROUP BY app`).all(auditId);
  return Object.fromEntries(rows.filter(r => READY_APPS.has(r.app)).map(r => [r.app, r.n]));
}

/** How the ready copy differs from now: records saved again, added or removed since. */
function drift(was, now) {
  let changed = 0, added = 0, removed = 0;
  for (const [id, v] of Object.entries(now)) {
    if (!(id in was)) added++;
    else if (was[id] !== v) changed++;
  }
  for (const id of Object.keys(was)) if (!(id in now)) removed++;
  return { changed, added, removed, total: changed + added + removed };
}

/**
 * The readiness of every app of an audit: { app: { status, name, records, ready_at, ready_by_name,
 * note, drift } }. status: "ready" | "changed" (saved after ready) | "in_progress" (data, not ready).
 * Apps without data and never marked are left out.
 */
export function readiness(db, auditId) {
  const data = appsWithData(db, auditId);
  const marks = db.prepare('SELECT r.*, u.name AS ready_by_name FROM app_ready r JOIN users u ON u.id = r.ready_by WHERE r.audit_id = ?').all(auditId);
  const out = {};
  for (const m of marks) {
    const d = drift(JSON.parse(m.versions || '{}'), currentVersions(db, auditId, m.app));
    out[m.app] = { status: d.total ? 'changed' : 'ready', name: appName(m.app), records: data[m.app] || 0,
      ready_at: m.ready_at, ready_by_name: m.ready_by_name, note: m.note || '', drift: d };
  }
  for (const [app, n] of Object.entries(data)) if (!out[app]) out[app] = { status: 'in_progress', name: appName(app), records: n, ready_at: null, ready_by_name: null, note: '', drift: null };
  return out;
}

/** Apps that hold data but are not ready (or changed since), for Finalise. */
export function notReady(db, auditId) {
  return Object.entries(readiness(db, auditId)).filter(([, r]) => r.status !== 'ready' && r.records > 0).map(([app, r]) => ({ app, ...r }));
}

export function markReady(db, { auditId, app, userId, note = '', ip = null }) {
  if (!READY_APPS.has(app)) fail(400, 'This app has no part to mark ready.');
  const versions = currentVersions(db, auditId, app);
  db.prepare(`INSERT INTO app_ready (audit_id, app, ready_by, ready_at, versions, note) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (audit_id, app) DO UPDATE SET ready_by = excluded.ready_by, ready_at = excluded.ready_at, versions = excluded.versions, note = excluded.note`)
    .run(auditId, app, userId, Date.now(), JSON.stringify(versions), String(note || '').trim().slice(0, 300) || null);
  logActivity(db, { userId, action: 'app.ready', target: auditId, detail: `${app} (${Object.keys(versions).length} records)`, ip });
  publish(db, { audit_id: auditId, app, what: 'ready' });
  return readiness(db, auditId)[app] || { status: 'ready', name: appName(app), records: 0 };
}

export function clearReady(db, { auditId, app, userId, ip = null }) {
  const r = db.prepare('DELETE FROM app_ready WHERE audit_id = ? AND app = ?').run(auditId, app);
  if (r.changes) {
    logActivity(db, { userId, action: 'app.not_ready', target: auditId, detail: app, ip });
    publish(db, { audit_id: auditId, app, what: 'ready' });
  }
  return readiness(db, auditId)[app] || null;
}

/**
 * The records of one app exactly as they were when it was marked ready (rows shaped like
 * PULL_COLUMNS). A record saved again since comes from its history; one added since is left out.
 */
export function readyRecords(db, auditId, app, liveRows) {
  const m = db.prepare('SELECT versions FROM app_ready WHERE audit_id = ? AND app = ?').get(auditId, app);
  if (!m) return null;
  const want = JSON.parse(m.versions || '{}');
  const old = db.prepare(`SELECT v.payload, v.saved_at, v.user_id, u.name AS name FROM record_versions v
    LEFT JOIN users u ON u.id = v.user_id WHERE v.record_id = ? AND v.version = ?`);
  const out = [];
  for (const r of liveRows) {
    if (!(r.id in want)) continue;
    if (r.version === want[r.id]) { out.push(r); continue; }
    const v = old.get(r.id, want[r.id]);
    if (v) out.push({ ...r, version: want[r.id], payload: JSON.parse(v.payload), saved_at: v.saved_at, updated_by: v.user_id, updated_by_name: v.name });
  }
  return out;
}
