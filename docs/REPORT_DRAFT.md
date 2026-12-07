# The report draft written with Claude, and its review

One report connector (repo `report_studio_ares`, `https://mcp.arenergyservices.in/mcp`) reads an audit,
lets Claude write the report, and saves the draft here. People review it on the audit's page in the
Console. Only an approved report prints as final. Code: `lib/routes-report.js`; tables
`report_drafts` and `report_draft_sections` (`lib/db.js`).

```
Claude ──(connector)──► PUT  /api/audits/:id/report-draft          saved, section by section, status "pending"
People (Console) ─────► POST /api/audits/:id/report-draft/sections/:sid   accept | edit | reject | reopen
Admin (Console) ──────► POST /api/audits/:id/stage {to: "approved"}       approves the report
Claude or Console ────► the connector prints: final only if approved and every section accepted,
                        otherwise stamped DRAFT; the PDF is stored with the audit's files
Publish ──────────────► POST /api/audits/:id/stage {to: "published"}      attaches the final PDF by itself
```

## Who may do what

| | AI sign-in (the connector) | People (Console, or a `report` app sign-in) |
|---|---|---|
| Read the draft and its review state | yes, audits with AI access on | yes |
| Save sections | yes; accepted sections are never overwritten | no |
| Accept, edit, reject, reopen a section | no | yes |
| Discard the whole draft | no | audit lead, Admin, Super Admin |
| Approve (Review → Approved) | no | Admin, Super Admin (`lib/stages.js`) |
| Store a printed PDF | yes, as file kind `scan`, PDF only | — |

Once the audit is **Approved** the text is frozen for everyone: to change a word, an Admin sends the
audit back to Review (with a reason). Any change to a section clears the "final" mark of a PDF
printed before it.

## The AI sign-in

The connector signs people in with `POST /api/device/login` and `"app": "report", "ai": true`
(`docs/SYNC_API.md`). That session (`sessions.ai = 1`) is held by this server, not by the connector:

- it reaches only routes marked `ai: true` in the router (`server.js`): `/api/device/me`,
  `/api/device/logout`, the read API, file download and the PDF upload, the draft routes and
  `/api/ai/log`. Anything else answers `403 ai_session` (no sync, no profile, no Console routes);
- each of those serves only audits whose AI access is on (`lib/ai-access.js`: demo audits, or a real
  audit for three days after the Super Admin turns it on, never once published or archived);
- `/api/device/me` lists only those audits.

## Draft format

```json
{
  "template": "walkthrough" | "detailed",
  "note": "one line for the reviewers",
  "settings": { "cover": "geda" | "commercial", "cover_photo": "P.<id>", "highlights": [{ "fact": "F.<id>", "label": "…" }] },
  "context": { "company": "…", "site": "…", "facts": { "<id>": { "label": "…", "display": "…" } },
               "tables": { "T.<id>": { "title": "…", "rows": 4 } }, "charts": { "C.<id>": { "title": "…" } },
               "photos": { "P.<id>": { "caption": "…", "kind": "photo" | "thermal", "file_id": "<ARES file id>" } } },
  "sections": [{ "id": "summary", "title": "Executive summary", "position": 1, "blocks": [ … ] }]
}
```

Blocks are the connector's "report-draft v1" blocks: `text`, `list`, `table`, `charts`, `photos`,
`recommendations` (a reviewer may set `"dropped": true` on one recommendation to leave it out).
Figures in text are references `[[F.<id>]]`; `[[COMPANY]]` and `[[SITE]]` stand for the names.
`context` is what the Console shows in place of the references (exact values and real names); it
comes from the connector with each save and never goes to the AI. Every reference in a section,
whether saved or edited, must exist in `context`, so an edit cannot point at a figure that is not
in the audit.

`GET /api/audits/:id/report-draft` returns `{ audit, draft, can }`; `draft` holds the sections
with `status`, `edited`, `comment` (why rejected), `revision`, and for people `ai_blocks` (what
Claude wrote) when a section was edited; `counts`, `frozen`, `final_ok` (approved and every section
accepted) and `pdf` (the last printed PDF: `file_id`, `final`, `pages`, `note`).

## Printing from the Console

"Print the final PDF" / "Print a draft PDF" on the audit's page calls
`POST /api/audits/:id/report-draft/print`. ARES makes a five-minute app sign-in for the person who
clicked and calls the connector at `REPORT_CONNECTOR_URL/internal/print` with the shared
`REPORT_CONNECTOR_KEY`; the connector answers only on the loopback address. Without both settings the
button is hidden and people ask Claude for the PDF instead. Settings (in the ARES service
environment, e.g. `/etc/ares-apps/console.env`):

```
REPORT_CONNECTOR_URL=http://127.0.0.1:8790
REPORT_CONNECTOR_KEY=<the same random value as RS_INTERNAL_KEY of the connector>
```

## The call log

The connector writes one line for every result it sends to Claude to `POST /api/ai/log` (who, which
audit, which tool, size, SHA-256; blocked results flagged). They go to `mcp_log`, the same table as
the older connector, and show on the audit's page under "What Claude asked for". A result that cannot
be logged is not sent.

## What the AI must never see

The read API adds `sensitive` for an AI sign-in only (`lib/ai-terms.js`): the company's names, places,
people (everyone with an ARES account and the advisors), identifying numbers (MSME, consumer and meter
numbers, pincode, phones, e-mails) and the single distinctive words of those names. The connector
masks all of them in every result and refuses a result that still holds one.

## The older connector

`/mcp` on `ops.` and `api.` (`lib/mcp.js`, personal tokens) is retired: it answers `410` with the new
address. `MCP_CONNECTOR=on` brings it back as it was.

## Real-time AI in Report Studio (experiment, branch `ai-assist`)

`lib/ai-assist.js` answers Report Studio directly, without Claude: "Ask AI now" for one chapter request,
and "AI insights" for a chapter or the whole report. ARES calls any OpenAI-compatible chat-completions
API with a key only it holds, and saves the answer as an `ai_suggestion` record (the same as the
connector's drafts, with `source: 'assist'`; insights have `purpose: 'insights'` and items of type
`insight`, which never print by themselves).

| Route (Report Studio sign-in or the Console) | Does |
|---|---|
| `GET /api/ai/assist/status?audit_id=` | on or off, provider and model, demo only or not, today's count and limits |
| `POST /api/ai/assist/ask` `{audit_id, chapter, text, focus, request_id}` | answers one request; the suggestion `answers` it |
| `POST /api/ai/assist/insights` `{audit_id, chapter}` (`all` for the whole report) | insights |

Privacy is the connector's (lib/mcp-guard.js): the saved facts sheet only, through its allow-list, under the
plant's code name; the whole prompt, the engineer's words included, is scanned for this audit's names,
people and numbers and not sent if one is found (`blocked`); the answer may give figures only as `[[F.id]]`
and is sent back once with the problems if it breaks a rule, then dropped (`invalid`).

Settings: `AI_ASSIST=on`, `AI_ASSIST_BASE_URL` (default Gemini's OpenAI-compatible address),
`AI_ASSIST_KEY` (or `GEMINI_API_KEY`), `AI_ASSIST_MODEL` (or `GEMINI_MODEL`), `AI_ASSIST_TIER` (`free`, the
default: demo audits only; `paid`: also real audits while their AI access is on), `AI_ASSIST_DAILY_MAX` (50),
`AI_ASSIST_AUDIT_DAILY_MAX` (25), `AI_ASSIST_USER_GAP_S` (15), `AI_ASSIST_TIMEOUT_S` (60),
`AI_ASSIST_REASONING` (not sent unless set), `AI_ASSIST_RETRIES` (2) and `AI_ASSIST_RETRY_MS` (2000) for a
5xx or dropped connection, `AI_ASSIST_BUDGET_S` (90: the whole request, backup included, ends before the
Cloudflare tunnel's 100 s).

Backups: when the main provider fails (down, timeout, quota, billing, key, model, unreadable answer) the same
request goes to NVIDIA NIM (`NVIDIA_NIM_KEY`; `NVIDIA_NIM_MODEL`, default `minimaxai/minimax-m3.1-flash`;
`NVIDIA_NIM_BASE_URL`, default `https://integrate.api.nvidia.com/v1/`), then to OpenRouter (`OPENROUTER_API_KEY`
and `OPENROUTER_MODEL`, off without a model; `OPENROUTER_BASE_URL`). A model setting may list several,
comma-separated, tried in order. Each has `<NAME>_TIMEOUT_S` (80) and `<NAME>_TIER` (`free`, the default: demo
audits only; `paid`: also real ones). `AI_ASSIST_BACKUPS=off` turns them all off. With a backup set, the main
provider gets at most 25 s and one retry; a backup is not started with less than 15 s of the budget left. The
answer is labelled with the provider that gave it, `ai_assist_log.model` names that model, the reply carries
`backup: true`, and `/api/ai/assist/status` lists `backups`. Every provider failure is written to the service log
(`ai-assist: …`), never the key or the prompt. Every question is a row in `ai_assist_log`; answers and
blocks are in the activity log (`ai.assist_answered`, `ai.assist_insights`, `ai.assist_blocked`).

The provider's refusals reach the engineer in plain words, by code: `quota` (used up for the day),
`quota_minute`, `billing`, `key`, `model`, `unavailable`, `timeout`; this server's own: `cap`, `cap_audit`,
`slow_down`, `not_allowed`, `no_sheet`, `blocked`, `invalid`.

## AI answers through the connector (experiment, branch `connector-direct`, 2026-12-07)

On the test server the AI works only through the Report Studio connector (`report_studio_ares`); the API
feature above stays in the code, off unless `AI_ASSIST=on`. Report Studio keeps its questions in the facts
sheet (`requests`, each with `kind` `ask` or `insights`); the connector's `get_questions` reads them and
`answer_question` writes the answer here:

`POST /api/audits/:id/ai-suggestions` (AI sign-in only; the audit must not be finished or approved)

```
{ note?, purpose: 'ask' | 'insights' | 'draft', chapter, answers: [request id, ...], client: 'Claude',
  items: [ {type:'text', slot, text} | {type:'reco', equipment, title, observation, recommendation, priority}
         | {type:'chart', series, chart, title, caption} | {type:'insight', chapter, title, text, level} ] }
```

The checks are those of "Ask AI now" (lib/ai-connector.js, using lib/ai-assist.js and lib/mcp-guard.js):
figures only as `[[F.id]]` that exist in the audit's latest saved facts sheet, no typed numbers or number
words, no unit after a reference, nothing that names the company, site, people or their numbers. A broken
answer gets `422` with `problems` (the AI fixes it and sends again). A good one is saved as an
`ai_suggestion` record (`source: 'connector'`, the references replaced by Report Studio's own values,
`answers` = the question ids), the live event `ai` is sent and `ai.connector_answered` is logged.

Settings for a server that connects the AI once and keeps it connected (defaults keep today's behaviour):

| Setting | Default | Meaning |
|---|---|---|
| `AI_SESSION_DAYS` | unset (a week) | how long an AI sign-in lives from its last use (at most 730) |
| `AI_ACCESS_GATE` | `on` | `off`: an AI sign-in reaches every audit its person may use, without the per-audit "AI access" switch. Production keeps `on` |

The signed-in person sees their AI connections with `GET /api/device/ai-sessions` (`id`, `client`,
`created_at`, `last_used_at`, `expires_at`) and cuts one off with `POST /api/device/ai-sessions/:id/revoke`.
A revoked, expired or removed connection makes the connector's next call fail with 401.
