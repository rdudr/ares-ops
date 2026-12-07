// The answer an AI gives through the Report Studio connector (report_studio_ares) to a question asked in
// Report Studio, saved as an ai_suggestion record: the same record lib/ai-assist.js writes, so Report Studio
// shows it for accept / edit / reject. The AI writes figures only as [[F.id]]; they are checked against the
// audit's latest saved facts sheet and replaced by Report Studio's own values before saving.
import crypto from 'node:crypto';
import { HttpError, fail } from './http.js';
import { logActivity } from './db.js';
import { publish } from './events.js';
import { sensitiveTerms, forSheet, leaks } from './mcp-guard.js';
import { readSheet, readReportState, checkAsk, checkInsights } from './ai-assist.js';

const PURPOSES = new Set(['ask', 'insights', 'draft']);
const str = (v, max) => String(v ?? '').slice(0, max);

/**
 * body: { note?, purpose, chapter, answers: [request id], client, items: [...] }.
 * Returns { ok, id, items } or fails with 422 and the problems listed.
 */
export function saveConnectorAnswer(db, { audit, user, body, ip, now = Date.now() }) {
  const b = body || {};
  const purpose = PURPOSES.has(b.purpose) ? b.purpose : fail(400, 'purpose must be ask, insights or draft.');
  const chapter = str(b.chapter, 80);
  const answers = (Array.isArray(b.answers) ? b.answers : []).map(a => str(a, 80)).filter(Boolean).slice(0, 20);
  const raw = Array.isArray(b.items) ? b.items : fail(400, 'items must be a list.');
  if (!raw.length) fail(400, 'Send at least one item.');
  if (raw.length > 40) fail(400, 'At most 40 items in one answer.');
  const sheet = readSheet(db, audit.id);
  if (!sheet) fail(409, 'Report Studio has not saved this report\'s figures yet. Save the report once, then answer.', 'no_sheet');
  const chapters = new Map((sheet.modules || []).map(m => [m.id, m.title]));
  const terms = forSheet(sensitiveTerms(db, audit.id, readReportState(db, audit.id)), sheet);

  let check;
  if (purpose === 'insights') {
    if (chapter !== 'all' && !chapters.has(chapter)) fail(400, `"${chapter}" is not a chapter of this report.`, 'chapter');
    const list = raw.filter(x => x && x.type === 'insight').map(x => ({ chapter: x.chapter || x.module || chapter, title: x.title, text: x.text, level: x.level }));
    if (!list.length) fail(400, 'Send insight items ({type:"insight", chapter, title, text, level}).');
    check = checkInsights({ insights: list }, sheet, terms, chapters, chapter);
  } else {
    if (!chapters.has(chapter)) fail(400, `"${chapter}" is not a chapter of this report.`, 'chapter');
    const hasSlot = (sheet.slots || []).some(s => s.id === `chapter:${chapter}`);
    const texts = raw.filter(x => x && x.type === 'text').map(x => str(x.text, 20000).trim()).filter(Boolean);
    const answer = {
      note: str(b.note, 300),
      text: texts.join('\n\n'),
      recos: raw.filter(x => x && x.type === 'reco').map(x => ({ equipment: x.equipment, title: x.title, observation: x.observation, recommendation: x.recommendation, priority: x.priority })),
      charts: raw.filter(x => x && x.type === 'chart').map(x => ({ series: x.series, type: x.chart, title: x.title, caption: x.caption })),
    };
    if (!answer.text && !answer.recos.length && !answer.charts.length) fail(400, 'Send text, reco or chart items.');
    check = checkAsk(answer, sheet, terms, chapter, hasSlot);
  }
  if (!check.ok) {
    logActivity(db, { userId: user.id, action: 'ai.connector_refused', target: audit.id, detail: `${purpose} ${chapter}: ${check.errors.length} problem(s)`, ip });
    const e = new HttpError(422, 'The answer breaks the report rules, so it was not saved.', 'invalid');
    e.problems = check.errors.slice(0, 20);
    throw e;
  }
  const items = check.items(sheet.facts || []);
  const note = b.note && !leaks(String(b.note), terms).length ? str(b.note, 200) : '';
  const client = str(b.client, 60).replace(/[^\w .()-]/g, '') || 'AI connector';
  const id = `ai-${audit.id}-${now.toString(36)}${crypto.randomBytes(2).toString('hex')}`.replace(/[^A-Za-z0-9-]/g, '-');
  const payload = { schema: 'ares-ai-suggestion/v1', at: now, by: user.name, client, source: 'connector', purpose, chapter, note,
    facts_version: sheet._version, items, answers };
  db.prepare(`INSERT INTO records (id, audit_id, app, user_id, updated_by, device_id, kind, tag, taken_at, saved_at, synced_at, version, payload)
    VALUES (?, ?, 'report', ?, ?, 'ai-connector', 'ai_suggestion', NULL, ?, ?, ?, 1, ?)`).run(id, audit.id, user.id, user.id, now, now, now, JSON.stringify(payload));
  logActivity(db, { userId: user.id, action: 'ai.connector_answered', target: audit.id, detail: `${purpose} · ${chapter} · ${items.length} item(s) · ${client}`, ip });
  publish(db, { audit_id: audit.id, app: 'report', what: 'ai' });
  return { ok: true, id, items: items.length };
}
