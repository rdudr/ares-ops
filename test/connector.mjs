// The AI answers written through the Report Studio connector (lib/ai-connector.js), the AI sessions'
// lifetime and the per-audit gate switch (AI_ACCESS_GATE), and the AI connections list.
// Run: npm test (after the others)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, tx } from '../lib/db.js';
import { createDemoAudit } from '../lib/demo.js';
import { createServer } from '../server.js';
import { checkText, equipmentTags } from '../lib/mcp-guard.js';

delete process.env.AI_ACCESS_GATE; delete process.env.AI_SESSION_DAYS;
const db = openDb(':memory:');
const filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ares-conn-files-'));
const { server, setupCode } = createServer(db, { filesDir });
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
let passed = 0;
const step = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const PW = 'Connector-test-2026';
const J = { 'Content-Type': 'application/json' };
await fetch(base + '/api/setup', { method: 'POST', headers: { ...J, 'X-ARES': '1' }, body: JSON.stringify({ code: setupCode, name: 'Asha Admin', login_id: 'asha', password: PW }) });
const sa = db.prepare("SELECT * FROM users WHERE role = 'super_admin' LIMIT 1").get();
const demo = tx(db, () => createDemoAudit(db, sa, { ip: 'test', filesDir })).audit_id;
const signIn = async ai => (await (await fetch(base + '/api/device/login', { method: 'POST', headers: J,
  body: JSON.stringify({ login_id: 'asha', password: PW, app: 'report', device_id: ai ? 'Claude' : 'rs-test', ...(ai ? { ai: true } : {}) }) })).json()).token;
const call = token => async (method, p, body) => {
  const r = await fetch(base + p, { method, headers: { ...J, Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json() };
};
const rs = call(await signIn(false));

// A real company's audit: copies of the demo's rows under new ids.
const real = 'AU-2526-0998';
const clone = (table, id, changes) => {
  const row = { ...db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id), ...changes };
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => row[c]));
};
const demoRow = db.prepare('SELECT * FROM audits WHERE id = ?').get(demo);
const demoSite = db.prepare('SELECT * FROM sites WHERE id = ?').get(demoRow.site_id);
clone('clients', demoSite.client_id, { id: 'C-REAL', name: 'Navrang Dyeing Works' });
clone('sites', demoSite.id, { id: 'S-REAL', client_id: 'C-REAL', name: 'Unit 2', industry_tag: 'TX-SRT-998' });
clone('audits', demo, { id: real, site_id: 'S-REAL', synthetic: 0, ai_until: null });

const sheet = { schema: 'postman-facts/v1', reportType: 'detailed',
  modules: [{ id: 'bills', title: 'Electricity bill', enabled: true }, { id: 'motors', title: 'Motor load analysis', enabled: true, records: 2 }],
  slots: [{ id: 'chapter:motors', label: 'Motor load analysis: analysis', module: 'motors', filled: false }],
  facts: [{ id: 'bill.kwh.total', module: 'bills', label: 'Units in the year', unit: 'kWh', value: 412000, display: '4,12,000 kWh' },
    { id: 'motor.M-01.load', module: 'motors', equipment: 'M-01', label: 'Load factor', unit: '%', value: 31.2, display: '31.2 %', flag: 'bad' }],
  series: [], candidates: [],
  requests: [{ id: 'req-1', kind: 'ask', chapter: 'motors', text: 'Why replace M-01?', focus: '', at: Date.now(), by: 'Asha', status: 'open' }] };
const saveSheet = async aid => {
  const now = Date.now();
  const r = await rs('POST', '/api/sync', { since: now, records: [
    { id: `rpt-${aid}`, audit_id: aid, kind: 'report', taken_at: now, saved_at: now, payload: { schema: 'postman-report/v1', n: 1, c: JSON.stringify({ company: { name: 'Kesarvan Fabrics', phone: '9824012345' } }) } },
    { id: `rpt-${aid}-facts`, audit_id: aid, kind: 'report_facts', taken_at: now, saved_at: now, payload: sheet }] });
  assert.ok(r.data.results.every(x => ['stored', 'updated'].includes(x.status)), JSON.stringify(r.data));
};
await saveSheet(demo); await saveSheet(real);

const ai = call(await signIn(true));
const answer = { purpose: 'ask', chapter: 'motors', answers: ['req-1'], client: 'Claude', note: 'Motors',
  items: [{ type: 'text', slot: 'chapter:motors', text: 'Motor M-01 runs at a load factor of [[F.motor.M-01.load]].' },
    { type: 'reco', equipment: 'M-01', title: 'Right-size M-01', observation: 'M-01 runs at [[F.motor.M-01.load]].', recommendation: 'Fit a smaller IE3 motor.', priority: 'high' }] };

await step('the gate is on by default: an AI session reaches a demo audit but not a real one', async () => {
  assert.equal((await ai('GET', `/api/audits/${demo}/data`)).status, 200);
  const mine = (await ai('GET', '/api/device/me')).data.audits.find(a => a.id === demo);
  assert.ok(mine.client_id && mine.site_id, 'the list carries the company and site ids the connector resolves');
  const r = await ai('GET', `/api/audits/${real}/data`);
  assert.equal(r.status, 403); assert.equal(r.data.code, 'ai_access_off');
  assert.equal((await ai('POST', `/api/audits/${real}/ai-suggestions`, answer)).status, 403);
});

await step('an answer is saved with Report Studio\'s own values and answers the request', async () => {
  const r = await ai('POST', `/api/audits/${demo}/ai-suggestions`, answer);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.items, 2);
  const rec = db.prepare("SELECT payload FROM records WHERE id = ?").get(r.data.id);
  const p = JSON.parse(rec.payload);
  assert.equal(p.schema, 'ares-ai-suggestion/v1'); assert.equal(p.source, 'connector'); assert.equal(p.client, 'Claude');
  assert.equal(p.purpose, 'ask'); assert.deepEqual(p.answers, ['req-1']);
  assert.match(p.items[0].text, /31\.2 %/); assert.ok(!p.items[0].text.includes('[['));
  assert.equal(p.items[1].type, 'reco');
  assert.ok(db.prepare("SELECT 1 FROM activity WHERE action = 'ai.connector_answered'").get());
});

await step('typed numbers, unknown references and identity are refused with the problems listed', async () => {
  let r = await ai('POST', `/api/audits/${demo}/ai-suggestions`, { ...answer, items: [{ type: 'text', text: 'M-01 runs at 31 percent load.' }] });
  assert.equal(r.status, 422); assert.equal(r.data.code, 'invalid'); assert.ok(r.data.problems.length);
  r = await ai('POST', `/api/audits/${demo}/ai-suggestions`, { ...answer, items: [{ type: 'text', text: 'Load is [[F.no.such.fact]].' }] });
  assert.equal(r.status, 422);
  r = await ai('POST', `/api/audits/${demo}/ai-suggestions`, { ...answer, chapter: 'nope' });
  assert.equal(r.status, 400);
  r = await ai('POST', `/api/audits/${demo}/ai-suggestions`, { ...answer, items: [{ type: 'text', text: 'Written for Kesarvan Fabrics about [[F.motor.M-01.load]].' }] });
  assert.equal(r.status, 422);
});

await step('an equipment tag inside a longer equipment name may be written; typed figures may not', async () => {
  const sheet = { facts: [{ id: 'a', equipment: 'M-01 ETP pump' }, { id: 'b', equipment: 'P-02A' }, { id: 'c', equipment: 'AC-3 (north)' }],
    candidates: [{ id: 'k', equipment: 'TR-1 transformer' }], series: [{ id: 's', label: 'Load', points: [{ x: 'M-01 ETP pump' }] }] };
  const tags = equipmentTags(sheet), ids = new Set(['a']);
  for (const t of ['M-01', 'P-02A', 'AC-3', 'TR-1']) assert.ok(tags.includes(t), t);
  const ok = t => checkText('x', t, ids, [], tags).errors;
  assert.deepEqual(ok('Motor M-01 is lightly loaded at [[F.a]]; AC-3, TR-1 and P-02A are fine.'), []);
  for (const t of ['M-01 draws 22.6 at [[F.a]].', 'M-01 draws 15 kW.', 'Motor 01 is idle.', 'm-01 is idle.', 'M-012 is idle.', 'M-1.5 is idle.'])
    assert.ok(ok(t).length, t);
});

await step('insights are saved as insight items', async () => {
  const r = await ai('POST', `/api/audits/${demo}/ai-suggestions`, { purpose: 'insights', chapter: 'all', answers: ['req-9'], client: 'ChatGPT',
    items: [{ type: 'insight', chapter: 'motors', title: 'M-01 is lightly loaded', text: 'Load factor is [[F.motor.M-01.load]].', level: 'high' }] });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const p = JSON.parse(db.prepare('SELECT payload FROM records WHERE id = ?').get(r.data.id).payload);
  assert.equal(p.items[0].type, 'insight'); assert.equal(p.client, 'ChatGPT');
});

await step('an ordinary app sign-in cannot write AI answers', async () => {
  assert.equal((await rs('POST', `/api/audits/${demo}/ai-suggestions`, answer)).status, 403);
});

await step('AI_ACCESS_GATE=off opens every audit the person may use to an AI session', async () => {
  process.env.AI_ACCESS_GATE = 'off';
  try {
    assert.equal((await ai('GET', `/api/audits/${real}/data`)).status, 200);
    const r = await ai('POST', `/api/audits/${real}/ai-suggestions`, answer);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.ok((await ai('GET', '/api/device/me')).data.audits.some(a => a.id === real));
  } finally { delete process.env.AI_ACCESS_GATE; }
  assert.equal((await ai('GET', `/api/audits/${real}/data`)).status, 403);
});

await step('AI_SESSION_DAYS sets the AI session\'s life and renews it on use; ordinary sessions stay a week', async () => {
  process.env.AI_SESSION_DAYS = '365';
  try {
    const t = await signIn(true);
    const h = c => db.prepare("SELECT expires_at, ai FROM sessions ORDER BY created_at DESC, rowid DESC LIMIT 1").get();
    const e = h().expires_at - Date.now();
    assert.ok(Math.abs(e - 365 * 86400000) < 60000, 'a year');
    db.prepare('UPDATE sessions SET expires_at = ? WHERE ai = 1 AND device_id = ?').run(Date.now() + 1000, 'Claude');
    assert.equal((await call(t)('GET', '/api/device/me')).status, 200);
    const x = db.prepare("SELECT expires_at FROM sessions WHERE ai = 1 ORDER BY expires_at DESC LIMIT 1").get().expires_at - Date.now();
    assert.ok(x > 364 * 86400000, 'renewed');
    const plain = db.prepare('SELECT expires_at FROM sessions WHERE ai = 0 AND device_id = ?').get('rs-test').expires_at - Date.now();
    assert.ok(plain < 8 * 86400000, 'ordinary session is a week');
  } finally { delete process.env.AI_SESSION_DAYS; }
});

await step('a person lists and revokes their AI connections', async () => {
  const t = await signIn(true); const mine = call(t);
  const list = await rs('GET', '/api/device/ai-sessions');
  assert.equal(list.status, 200); assert.ok(list.data.sessions.length >= 2);
  assert.ok(list.data.sessions.every(s => s.id && s.client && s.created_at && s.expires_at));
  assert.equal((await mine('GET', '/api/device/ai-sessions')).status, 403, 'an AI session cannot manage connections');
  const id = list.data.sessions[0].id;
  assert.equal((await rs('POST', `/api/device/ai-sessions/${id}/revoke`)).status, 200);
  assert.equal((await rs('POST', `/api/device/ai-sessions/${id}/revoke`)).status, 404);
  assert.equal((await rs('POST', '/api/device/ai-sessions/zzzz/revoke')).status, 404);
  const all = (await rs('GET', '/api/device/ai-sessions')).data.sessions;
  assert.ok(!all.some(s => s.id === id));
  for (const s of all) await rs('POST', `/api/device/ai-sessions/${s.id}/revoke`);
  assert.equal((await mine('GET', '/api/device/me')).status, 401, 'a revoked connection signs out');
});

await step('an answer naming a state, a discom or an estate is refused; report words and figures are not', async () => {
  const { sensitiveTerms, forSheet } = await import('../lib/mcp-guard.js');
  const terms = forSheet(sensitiveTerms(db, real, {}), { modules: [{ title: 'Electricity bill' }], facts: [{ label: 'Power factor' }] });
  const ids = new Set(['bill.kwh.total']);
  const errs = t => checkText('x', t, ids, terms).errors;
  for (const t of ['The plant in Gujarat is fine.', 'Billed by Dakshin Gujarat Vij Company Ltd.', 'DGVCL tariff applies.', 'Torrent Power supplies it.',
    'Water from GIDC Water is used.', 'A MIDC shed in Maharashtra.', 'tamil nadu and TANGEDCO', 'BESCOM, Karnataka'])
    assert.ok(errs(t).some(e => /contains a name/.test(e)), t);
  for (const t of ['Power factor is low; see [[F.bill.kwh.total]].', 'Water use and electricity from the grid.', 'A torrent of data, no power cut.', 'Electricity bill: [[F.bill.kwh.total]] units.'])
    assert.deepEqual(errs(t), [], t);
  // The plant's own state is added by name.
  db.prepare('UPDATE sites SET state = ? WHERE id = ?').run('Zubeda Pradesh', 'S-REAL');
  assert.ok(checkText('x', 'In Zubeda Pradesh', ids, sensitiveTerms(db, real, {})).errors.length);
});

server.close();
fs.rmSync(filesDir, { recursive: true, force: true });
console.log(`\n${passed} connector checks passed`);
