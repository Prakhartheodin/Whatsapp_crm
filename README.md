# WhatsApp CRM

Two separate services in one repo:

| Service | Start it with | What it does |
|---|---|---|
| Booking collector | `npm start` | Reads 4 WhatsApp groups and collects taxi bookings on a dashboard |
| [Chat assistant](#chat-assistant) | `npm run chat:try` (no WhatsApp needed) | Answers approved staff in English, Hindi or Hinglish: stock and orders, tasks, notes, reminders, web search, voice notes, photos |

New here? [docs/HANDOVER.md](docs/HANDOVER.md) says where the work stands and what comes next.

## Booking collector

Listens to 4 WhatsApp groups as a linked device (read-only), stores every text message in
MongoDB, picks out car/taxi bookings, removes duplicates and sends each confirmed booking to the
outputs you turn on (Telegram, Google Sheets, WhatsApp to up to 5 numbers, an Excel file). Unclear messages go to a
Review queue. A dashboard shows bookings, the review queue, raw messages and the connection
status, with Excel export. Other collectors can push messages in through `POST /ingest`.
Telegram also gets an alert when the groups go quiet or the WhatsApp session drops.

**What is verified and what is not.**

- Tested by `npm test` with in-memory fakes (fake models, fake `fetch`, fake socket, fake clock):
  the HTTP API and login, capture into `raw_messages` and the hand-over to the pipeline (once per
  message, re-fed after a restart), detection, extraction and de-duplication against the sample
  file, the LLM wrapper, the Telegram/Sheets/WhatsApp-send outputs, heartbeat and retention, and
  the ban-risk rule that only `whatsapp/send.js` may send.
- The collector was started for real against a local MongoDB: login, Setup, the Excel file, a restart, and a real QR
  code from WhatsApp. No number was linked.
- **Never run for real:** no real WhatsApp number, Telegram or Google Sheets yet, on either service, nor Meta's
  servers. The chat assistant has been run with real OpenAI and its storage with a real MongoDB; the collector's own
  OpenAI option has not. The dashboard was checked against the preview server only.
- The booking detection rules are placeholders until real messages are in `test/samples.json`
  (see [Booking detection and samples](#booking-detection-and-samples)), so expect misses and false
  positives until then.

On the first real run, watch the Status screen and `pm2 logs` yourself rather than relying only on
the alerts.

## Contents

- [Documentation](#documentation) · [How it works](#how-it-works) · [Project layout](#project-layout)
- [Build status](#build-status) · [Configuration](#configuration) · [HTTP API](#http-api) · [Safety rules](#safety-rules)
- [Outputs](#outputs) · [Chat assistant](#chat-assistant) · [Booking detection and samples](#booking-detection-and-samples) · [Alerts and retention](#alerts-and-retention)
- [Setup on Windows](#setup-on-windows) · [Link the WhatsApp number](#link-the-whatsapp-number) · [Find the group IDs](#find-the-group-ids)
- [Create the admin login](#create-the-admin-login) · [Run](#run) · [Tests](#tests) · [Preview the dashboard](#preview-the-dashboard-without-whatsapp-or-mongodb)
- [Deploy to Ubuntu with pm2](#deploy-to-ubuntu-with-pm2) · [Back up the auth folder](#back-up-the-auth-folder) · [Re-link after a logout](#re-link-after-a-logout)
- [What each stop status means](#what-each-stop-status-means) · [Known gaps](#known-gaps)

## Documentation

| File | What it covers |
|---|---|
| [docs/HANDOVER.md](docs/HANDOVER.md) | Where the work stands, what is not proven yet, next steps. |
| [docs/changes/](docs/changes/) | One note per finished piece: what, why, how, thought process. |
| [product.md](product.md) | What the product is and why: the user, goals, non-goals, what would make it a failure, privacy, delivery order. |
| [design.md](design.md) | Technical design: stack, folder structure, data flow, WhatsApp ban-risk rules, data models, detection/extraction/dedupe plan, HTTP routes and auth, hardening, jobs, environment variables, `test/samples.json` format, build order, open questions. |
| [ui-ux.md](ui-ux.md) | Dashboard spec: navigation, the Login, Bookings, Review, Raw messages, Status and Export screens, states, visual system, responsive rules, accessibility. |
| [.env.example](.env.example) | Every environment variable, with comments. |

`design.md` is the source of truth for behaviour; this README is the how-to.

## How it works

```
WhatsApp groups ──> backend (Baileys linked device, read-only)
                        │  every text message / caption from the 4 target groups
                        v
                    MongoDB  raw_messages ──> detect ─> extract ─> dedupe ─> bookings
                        ^                       ^                               │ confirmed only
   spool file (if MongoDB is down, replayed later)                  Telegram / Sheets / WhatsApp send
                                                │
                    Express HTTP API ─ POST /ingest   <── session cookie (admin) or API token
                        │
                    frontend/  static dashboard: Bookings, Review, Raw, Status, Export, Setup

   jobs: heartbeat (quiet groups, session or MongoDB down -> Telegram), retention (purges old raw messages)
```

- One Node.js process runs the WhatsApp connection and the HTTP server.
- The dashboard is plain HTML/CSS/JS served by the same process; there is no build step.
- One admin account exists, stored in MongoDB (`admins`). There is no registration.

## Project layout

```
backend/            the service
  index.js          start-up: MongoDB -> HTTP -> WhatsApp
  config.js         environment variables
  logger.js         pino logger with phone-number masking
  models.js         RawMessage, Admin, Booking, IngestKey, ChatState, ChatJob, ChatTask, ChatNote
  whatsapp/         connection.js (session, reconnect), capture.js (store messages, spool),
                    send.js (the only sending code; off by default in the collector)
  chat/             the chat assistant
    index.js        start on a linked device; official.js + cloud.js: on the official Business API; setup.js: shared
    bot.js          what each message does; settings.js, state.js (pause, block), erp.js (asks the ERP)
    ai.js, web.js   the AI that works out requests; web search. media.js: voice notes, photos, PDFs
    jobs.js         everything that goes out at a set time; tasks.js, notes.js: the lists
    when.js, language.js, secret.js   times in three languages, replies, passwords and PINs
  pipeline/         rules.js (placeholder keywords), scorer.js, extractor.js, llm.js, dedupe.js, index.js
  outputs/          telegram.js, sheets.js, excel.js (export and Excel file), index.js (fan-out per confirmed booking)
  jobs/             heartbeat.js, retention.js, outbox.js (output retries), forward.js (every message), excel.js (EXCEL_FILE)
  auth/             password.js (scrypt), admin.js (single admin account)
  settings.js       what the Setup screen can change: checked, stored, applied without a restart
  http/             server.js, auth.js (session + token), routes.js, setup.js (the Setup screen)
frontend/           dashboard (login.html, index.html, app.js, setup.js, theme.js, api.js, format.js, app.css)
scripts/            groups.js, create-admin.js, mock-api.js, dev-real-api.js (dashboard previews, made-up data),
                    chat-standalone.js (the assistant on sample data)
test/               node:test suites (npm test)
ecosystem.config.cjs  pm2 config
product.md, design.md, ui-ux.md   project docs
```

One `package.json` at the root covers backend and frontend.

## Build status

| # | Step | State |
|---|---|---|
| 1 | WhatsApp connection: QR or pairing-code login, saved session, reconnect with backoff | Built; not yet run against a linked number |
| 2 | `npm run groups` | Built; not yet run against a linked number |
| 3 | Raw capture into `raw_messages` | Built; not yet run against a real MongoDB |
| 4-6 | Booking detection, extraction, de-duplication | Built and tested with fakes; rules are **placeholders** until real samples are supplied |
| 7 | Outputs: Google Sheets, Telegram, WhatsApp send | Built and tested with a fake `fetch` / socket; not yet run against Telegram or Google |
| 8 | HTTP API: health, export, bookings, raw, `POST /ingest` | Built and tested with in-memory fakes |
| 9 | Heartbeat alerts, retention purge | Built and tested with a fake clock |
| 10 | Dashboard | Built; verified against the preview server only |
| 11 | Chat assistant (`npm run chat`) | Built; run with real OpenAI on sample data, and with real MongoDB. Not yet run on a real WhatsApp number, against Meta, or with real ERP data and a real AI key together |

The optional LLM pass (OpenAI) is built and tested with a fake `fetch` only.

## Configuration

Copy `.env.example` to `.env`; its comments explain each value. Booleans are `true` or `false`.

| Variable | Required | Meaning |
|---|---|---|
| `MONGODB_URI` | yes | MongoDB connection string |
| `API_TOKEN` | yes | 32+ characters; for scripts and monitoring (`x-api-token` header) |
| `SESSION_SECRET` | yes | 32+ characters; signs the dashboard login cookie |
| `TARGET_GROUP_IDS` | no | Group IDs, comma-separated. Only until the first save on the [Setup screen](#the-setup-screen) |
| `AUTH_DIR` | recommended on Windows | Where the WhatsApp session keys live. Keep it outside OneDrive/Dropbox |
| `PAIRING_PHONE_NUMBER` | no | Terminal linking only: a pairing code instead of a QR |
| `NODE_ENV`, `PORT`, `HOST` | no | `HOST` defaults to 127.0.0.1, this machine only; `0.0.0.0` opens the dashboard to your network. `production` marks the cookie `Secure` |
| `CHAT_*`, `ERP_*`, `WA_CLOUD_*` | for the chat assistant | See [Chat assistant](#chat-assistant) and `.env.example`; the collector ignores them |
| `LOG_LEVEL` | no | Default `info`; phone numbers are masked at `info` and above |
| `HEARTBEAT_MINUTES` | no | Default 120. Telegram alert after this long without any group message (08:00-23:00 IST) |
| `SESSION_DOWN_ALERT_MINUTES` | no | Default 10. Telegram alert when WhatsApp or MongoDB is not connected this long |
| `RETENTION_DAYS` | no | Default 30, at most 3650. Raw messages older than this are deleted daily; `0` keeps them forever |
| `TELEGRAM_ENABLED` | no | Default `false`. Booking and heartbeat alerts to Telegram |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | when Telegram is on | Bot token from @BotFather; the chat or group to post to |
| `SHEETS_ENABLED` | no | Default `false`. One Google Sheets row per confirmed booking |
| `GOOGLE_SHEET_ID`, `GOOGLE_SERVICE_ACCOUNT_JSON` | when Sheets is on | The id from the sheet URL; path to the service-account key file |
| `GOOGLE_SHEET_RANGE` | no | Default `Sheet1!A1`; the tab the rows are appended to. Must name the tab and start at column A |
| `WHATSAPP_SEND_ENABLED` | no | Default `false`. Ban risk; see [Outputs](#outputs). This and the next three: only until the first save on the [Setup screen](#the-setup-screen) |
| `TARGET_NUMBER` | when WhatsApp send is on | The number that receives the messages (digits with country code), or up to 5 separated by commas |
| `FORWARD_ALL_MESSAGES` | no | Default `false`. Forwards every group text to those numbers; see [Outputs](#outputs) |
| `EXCEL_FILE` | no | Default empty (off). Path of an `.xlsx` kept up to date with all confirmed bookings |
| `LLM_ENABLED` | no | Default `false`. Ask OpenAI about messages the rules are unsure of |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | when the LLM is on; optional for the chat assistant | API key, and a model that supports JSON-schema output (the chat assistant has a default model) |
| `LLM_CONFIRM_THRESHOLD` | no | Default 0.8. LLM confidence needed to confirm; lower goes to Review |

An enabled output or LLM with a missing setting stops the service at start with one `fatal` log
line naming the variable. So does a malformed value (e.g. `TELEGRAM_ENABLED=yes`, `RETENTION_DAYS=-1`),
for the service and for `npm run groups` / `npm run create-admin`.

## HTTP API

Every route except `POST /login` and the static dashboard files needs the admin session cookie
or the API token (`x-api-token` header, or `?token=`).

| Method | Path | Purpose |
|---|---|---|
| POST | `/login`, `/logout` | Admin session |
| GET | `/api/me` | Who is logged in |
| GET | `/health` | WhatsApp state, last message time per group, today's counts |
| GET, POST | `/api/setup` | The Setup screen's settings and link state; admin login only, not the API token |
| POST | `/api/whatsapp/link`, `/api/whatsapp/cancel` | Start (QR, or a code for `{ phone }`) or cancel linking; admin login only |
| GET | `/api/whatsapp/groups` | Groups the linked number is in; admin login only |
| GET | `/api/bookings` | Paged bookings; `status`, `from`, `to`, `source`, `q`, `page` |
| POST | `/api/bookings/:id/confirm` \| `reject` \| `undo` | Review decisions |
| GET | `/api/raw` | Paged raw messages; `group`, `q`, `from`, `to`, `page` |
| GET | `/export` | Excel file of confirmed bookings; `from`, `to`, `source` |
| POST | `/ingest` | Run one message from another collector through the booking pipeline |

Dates are full ISO-8601 with a time zone, or a bare `YYYY-MM-DD` (a whole day in IST).

`POST /ingest` takes JSON `{ source, rawText, receivedAt }`: `source` 1-100 characters
(e.g. `app`), `rawText` 1-4000 characters, `receivedAt` a full ISO-8601 timestamp with a time
zone, at most 5 minutes in the future and 7 days in the past. It answers `{ status, bookingId?, duplicateOf? }` with
`status` one of `confirmed`, `review`, `duplicate`, `ignored`, or `400 { error }` for a bad
body. The text is kept on the booking only, not in raw messages.

- Optional `clientMessageId` (1-100 characters): a collector that may send the same message twice
  sets it to a stable id per message. A repeat of the same `source` (case and surrounding spaces
  ignored) + `clientMessageId` within 7 days returns the first answer without running the pipeline
  again (`409` while the first is still being processed: retry shortly). An id whose request died
  (service restart) is freed at the next start; one whose result could not be stored is freed at once. A request without
  `clientMessageId` is not idempotent: sending it twice processes it twice (de-duplication may
  still fold the copy).
- Rate limit: 60 requests per rolling minute per credential (API token or login) and client IP;
  over it, `429 { error, retryAfterSec }` with a `Retry-After` header.

```
curl -X POST http://localhost:3000/ingest \
  -H "content-type: application/json" \
  -H "x-api-token: $API_TOKEN" \
  -d '{"source":"app","rawText":"Cab needed Delhi to Agra tomorrow 6 am, 9876543210","receivedAt":"2026-11-23T09:15:00+05:30"}'
```
Details and response shapes are in [design.md](design.md) section 8.

## Safety rules

- The collector's WhatsApp session is read-only (the [chat assistant](#chat-assistant) is a separate session that replies): no read receipts, no presence, no joining groups, no
  contact or member fetching beyond the one call `npm run groups` needs. Nothing is sent
  unless you set `WHATSAPP_SEND_ENABLED=true` (see [Outputs](#outputs)).
- Baileys is an unofficial WhatsApp client. Using it carries some risk of the number being
  restricted even when read-only.
- The auth folder gives full access to the WhatsApp account. Never commit it, never keep it in a
  cloud-synced folder, back it up encrypted.
- Phone numbers are personal data: masked in logs, shown in full in the logged-in dashboard and
  in exports. Enabled outputs (Telegram, Sheets, WhatsApp send) and the LLM receive full numbers
  and message text, and those leave this server.

## Outputs

Each confirmed booking (confirmed by the rules, the LLM, or you in Review) is sent to the outputs
that were enabled when it was confirmed. Review items are not sent. One output failing is logged
and does not stop the others.

**The guarantee.** Every output enabled when a booking is confirmed gets it, or, after 7 days of
failing, the booking is marked as failed for that output: logged once and counted on the Status
screen (`/health` `counts.outputsFailed`). This holds even if the service stops or MongoDB fails
right after confirming: the first send is then made by the retries (that output is counted as
pending, `counts.outputsPending`, meanwhile). A booking is never dropped silently. A second copy can only
happen when the outcome of a send is genuinely unknown (a timeout, or a crash between sending and
recording it). Google Sheets then finds its own row and adds no second one. Telegram and WhatsApp
cannot be asked, so they send the copy with the first line "Possible repeat (delivery of the first
copy could not be confirmed)".

How: right before each send the booking is marked "sending" for that output (for WhatsApp, when the
message leaves the sender queue for the socket); the result is recorded as soon as that output
finishes (retried a few times if MongoDB blips). A mark with no result means the outcome is
unknown. Retries:

- every 2 minutes for the first 5 attempts, then hourly, until delivered or 7 days old. One
  `error` log line at the switch to hourly, one when given up. Bookings still being retried are
  `counts.outputsPending`.
- only the outputs that have not got the booking yet, and only those enabled when it was confirmed:
  turning an output on later does not send it older bookings.
- a send that failed cleanly (the service answered with an error) is retried without the label.
- Undo (back to Review) stops the retries; confirming again sends only what is still missing.
- WhatsApp retries go through the same sender queue and limits as first sends.

**Telegram.** Create a bot with @BotFather and copy its token into `TELEGRAM_BOT_TOKEN`. Send the
bot a message (or add it to a group and post there), open
`https://api.telegram.org/bot<token>/getUpdates` in a browser and copy `chat.id` into
`TELEGRAM_CHAT_ID`. Set `TELEGRAM_ENABLED=true`. Telegram also gets the heartbeat alerts.

**Google Sheets** (one row per booking, columns A-K: received, trip time, pickup, drop, car, fare,
contact, source, confidence, original message, Booking ID):

1. In Google Cloud Console create a project and enable the **Google Sheets API**.
2. IAM & Admin > Service accounts > create one (no roles needed) > Keys > Add key > JSON.
   Save the file outside OneDrive, e.g. `C:\secrets\sheets-sa.json`.
3. Open the sheet and Share it with the service account's email
   (`...@...iam.gserviceaccount.com`) as Editor.
4. In `.env`: `GOOGLE_SHEET_ID` = the long id in the sheet URL, `GOOGLE_SERVICE_ACCOUNT_JSON` =
   the key file path, `GOOGLE_SHEET_RANGE` if the tab is not `Sheet1`, `SHEETS_ENABLED=true`.
   `GOOGLE_SHEET_RANGE` must name the tab and start at column A (`Bookings!A1`, `'My Tab'!A1`);
   anything else stops the service at start, because the Booking ID must land in column K.
5. Restart. A missing or bad key file stops the service at start with a clear message.

Values are written as plain text, so a message starting with `=` is never run as a formula.

Column K (Booking ID) is how a retry recognises a row it already wrote: before any retry the service
reads column K of the tab (one request; about 25 bytes per row, so 10 000 rows is about 250 kB).
Keep column K for the booking ids and do not sort or edit it. A new, empty sheet needs nothing; add
headers in row 1 if you like (`Booking ID` in K1). A sheet that already holds rows in the old
10-column layout keeps working: the old rows simply have an empty K. Do not put anything else in
column K.

**WhatsApp send** (`WHATSAPP_SEND_ENABLED`, default `false`). Sending from the linked number is
the main ban risk; leave it off unless you need it. When on, it sends the booking alert only to
the numbers in `TARGET_NUMBER` (the collector cannot send anywhere else; delivery is recorded and retried per number), waits a random 3-8 s before each message,
sends at most 10 per minute, queues up to 100 more (extras are dropped with a warning) and skips
a message while the session is not connected. The queue is in memory: a restart drops it (the
count is logged) and the retries above send those messages again. A message that was still waiting
in the queue is sent without a label; only one that had already been handed to the socket comes
labelled as a possible repeat. The target number is logged,
masked, at start.

**Forward every message** (`FORWARD_ALL_MESSAGES`, default `false`; needs WhatsApp send). Every new text or caption
from the target groups goes, word for word, to each number in `TARGET_NUMBER`. This is the riskiest setting for the
linked number, and it passes on group members' texts and phone numbers.

- Text only: no photos or voice notes, no "Forwarded" tag, and not who wrote it or in which group.
- The limit of 10 a minute covers everything sent: with 3 numbers that is about 3 group messages a minute. A
  message that could not go out within 2 hours is dropped, logged and counted on the Status screen.
- Waiting messages survive a restart. A booking alert waits behind at most one forward.
- After an unknown outcome a number gets one more copy, labelled "Possible repeat", never more.

**Excel file** (`EXCEL_FILE`). An `.xlsx` with all confirmed bookings, the same columns as Export, updated within a
minute of a change. For OneDrive, put it in the synced OneDrive folder of the computer the collector runs on; a server
without such a folder cannot reach OneDrive.

- The whole file is written again each time: edits made in it are lost. Work in a copy.
- While it is open in Excel it cannot be replaced; it is updated once you close it. The Status screen says so.
- An existing workbook that this service did not write is never replaced.

## Chat assistant

`npm run chat` starts a second, separate service: approved staff ask ERP questions in a private
WhatsApp chat and get the answer back. It does not touch the booking collector.

**Ban risk.** It replies to people, which WhatsApp may punish on an unofficial client. Link a spare
number, never the company's main one.

### On your own number ("Message yourself")

Link your own WhatsApp instead of a spare number and put that number in `CHAT_ALLOWED_NUMBERS`. You then
talk to the assistant in WhatsApp's "Message yourself" chat; its answers there start with *Assistant*.
What you write to other people is not read, and `/message` goes out as you.

The ban risk is then on your own number. Not with the official API: it needs a separate number.

### Try it without the ERP

Answers come from made-up sample data (every answer says so), not from the ERP. With `OPENAI_API_KEY` in
`.env` an AI answers from that data; without it, a keyword search does. **Privacy:** with a key, each
question goes to OpenAI ([what it sees](#the-ai-and-what-it-sees)).
`OPENAI_MODEL` is optional (default `gpt-5.6-luna`).

- `npm run chat:try`: in the terminal, as staff, admin, contact or stranger. No WhatsApp, MongoDB or
  `.env` needed.
- `npm run chat:standalone`: on real WhatsApp. In `.env` set `MONGODB_URI`, `CHAT_ALLOWED_NUMBERS`,
  `CHAT_ADMIN_NUMBERS` and, if wanted, `CHAT_CONTACTS`; `ERP_*` are not used. Then scan the QR code
  with the spare number. The same rules apply as below, and so does the ban risk.

`test/chat-random.test.js` lets random users loose on the bot. For a longer run set `RUNS` and `STEPS`;
`SEED` repeats one run.

### With the ERP

Set it up:

0. Do steps 1-3 of [Setup on Windows](#setup-on-windows) and set `MONGODB_URI` in `.env`. The ERP
   backend must be a version that has `POST /v1/ai/whatsapp`, with a real `OPENAI_API_KEY`.
1. In the ERP backend's `.env`, set `WHATSAPP_BOT_API_KEY` to a random value of 32+ characters
   (`node -p "require('crypto').randomBytes(32).toString('hex')"`) and restart it. The key can ask as
   any ERP user with a phone number: keep it as safe as an admin password.
2. Give each staff member's ERP user their WhatsApp number as phone number (with the country
   code, e.g. 919876543210). Two users with the same number are refused.
3. Here, fill in the `CHAT_*` and `ERP_*` lines of `.env` (explained in `.env.example`).
4. Run `npm run chat` in a real terminal and scan the QR code with the spare number.
   It is ready when the log says `whatsapp connected`. From an approved phone send `/status`; the
   answer is `Sending is on`. Then ask a question.

Keep the terminal open: closing it stops the assistant. Ctrl+C stops it, `npm run chat` starts it again
without a new QR. Do not run it under pm2: pm2 would keep reconnecting an account WhatsApp has blocked.

### On the official Business API

`npm run chat:official` runs the same assistant through Meta's official WhatsApp Business API instead of
a linked device. Bots are allowed there, so the number is not banned for being one. (`npm run
chat:official:sample` is the same on sample data, without the ERP.)

1. On developers.facebook.com create an app with the use case "Connect with customers through WhatsApp"
   and connect a business. Meta gives the app a free test number.
2. On the app's **API Setup** page: add your own phone as a recipient and verify it; copy the **Phone
   number ID**. Under **App settings > Basic** copy the **App secret**.
3. Create a system user token with the permissions `whatsapp_business_messaging` and
   `whatsapp_business_management` (Meta's Get Started guide, step 5; it expires after 60 days).
4. Put the four `WA_CLOUD_*` values in `.env` (see `.env.example`), next to `MONGODB_URI` and `CHAT_*`.
5. Give the webhook a public https address. It listens on `http://127.0.0.1:3100/webhook`; for a trial,
   `cloudflared tunnel --url http://localhost:3100` prints one (it changes at every start). In production
   use your reverse proxy.
6. Start `npm run chat:official`. Then in the app, **WhatsApp > Configuration**: callback URL
   `https://<your address>/webhook`, verify token = `WA_CLOUD_VERIFY_TOKEN`, and subscribe to `messages`.
7. From your phone, send `/status` to the business number.

Differences from the linked device:

- People must write to the number first. Free text can only be sent within 24 hours of their last
  message, so `/message` to a contact who has not written is refused, and its author is told. Template
  messages (pre-approved by Meta, paid) are not built.
- Reminders, planned messages and automatic answers reach at most 23 hours ahead and cannot repeat, and there is no daily
  summary, for the same reason. There is no web search either.
- Replies are counted by Meta: 1,000 a month per number are free, then each one is charged.
- A sender who uses a WhatsApp username can arrive without a phone number; the assistant ignores them
  and logs a warning.
- Private chats only. Meta's Groups API (groups of at most 8, created by the business) is not used.
- No 3-8 s delay. The limit of 10 messages a minute stays.

What staff can type:

| Message | What happens |
|---|---|
| any question | The ERP answers with that user's own permissions. It remembers the last 3 questions for 30 minutes |
| `/message Ravi: Your order is ready` | shows you a draft; nothing is sent yet |
| `send` / `cancel` | sends or drops your draft. A draft expires after 30 minutes, and a new `/message` replaces it. The contact sees only this number, so say who you are; replies from contacts are not passed on |
| `/remind kal subah saade 9 baje: call the supplier` | reminds you then. `every day 9am` and `har somvar subah 10 baje` repeat |
| `/message Ravi, tomorrow 9am: text` | a draft that goes out at that time once you approve it |
| `/nag 5pm: medicine` | the same as `/remind`, then again every 15 minutes, up to 8 times, until you write `done` or `ho gaya` |
| `/auto every day 9am: yarn stock kitna hai` | looks it up at that time and sends you the answer (at most 10 per person) |
| `/list`, `/delete 2` | your reminders, planned messages and automatic answers; drops number 2 |
| `/task friday: collect payment from Ravi`, `/tasks`, `/done 2` | your to-do list, private to you. The first task switches on a daily summary at 9 am |
| `/summary 8:30 am`, `/summary off` | when the daily summary comes; none is sent when nothing is pending |
| `/note Ravi only wants cotton`, `/notes`, `/forget 2` | what it remembers for you, private to you |
| `/web cotton yarn rate today` | searches the internet and gives the links |

With `OPENAI_API_KEY` set, all of these also work in plain words ("Ravi se friday tak payment lena hai", "yaad
rakhna...", "roz subah 9 baje yarn stock bhejo"), except `/message` and the commands below.

| Message | What happens |
|---|---|
| `/pause` | stops all sending at once, for everybody, also after a restart |
| `/status` | is sending on, and how many numbers are blocked |
| `/resume`, `/block 919876543210`, `/unblock 919876543210` | admins only |

### English, Hindi and Hinglish

- Times: `kal shaam sava 5 baje`, `2 ghante baad`, `कल सुबह साढ़े 9 बजे`. Hindi in Roman letters is matched by
  sound, so sawa / savaa, sade / sadhe / sarhe and pone / pauney all work (`backend/chat/when.js`). A word it
  does not know, or a time without morning or evening, is asked about and never guessed. So is midnight
  (`raat 12 baje`): people mean different dates by it. Every confirmation shows the time as understood.
- `bhejo`, `bhej do`, `भेजो` approve a draft like `send`; `mat bhejo`, `मत भेजो`, `रद्द करो` drop it. "haan", "ok"
  and "yes" do neither: while a draft waits, they get "not sent yet".
- Everyday replies come in the language the person last wrote in. Admin commands, delivery reports, `/help`
  and rare errors are in English.
- In plain words, the AI finds the day; the clock time is read from the person's own words by `when.js`.

### The AI, and what it sees

With `OPENAI_API_KEY` set, also when running with the ERP, an AI works out what each message wants and starts at most one
action; the code does it and words the reply. Without a key every question goes straight to the ERP, and the rest needs
the `/` commands.

- **Privacy:** each message goes to OpenAI with the last few messages (the ERP's answers included) and that person's own
  open tasks, notes and reminders, but without their phone number, and with storing turned off.
- Web search: a second AI gets only the search words, never notes or company data. Names from `CHAT_CONTACTS` and numbers
  the person did not just write are taken out, and the reply shows the words used. Other names are kept out by instruction
  only. What a page says is not kept in the conversation. At most 10 searches an hour per person; OpenAI charges extra
  for each. Not available on the official API, where Meta does not allow general AI assistants.
- Passwords, PINs, OTPs and card numbers that are typed are recognised by their form, refused, and not sent to an AI. That
  catches the usual ways of writing them, not every one, and voice notes and photos reach OpenAI before they can be checked.
- An automatic answer can only look things up. It cannot watch for something ("tell me when yarn is below 50 kg").

### Voice notes, photos and PDFs

With `OPENAI_API_KEY` set (also when running with the ERP), staff can send a voice note (up to 5 minutes), a photo
(5 MB) or a PDF (10 MB), with a question as caption if they like. It is turned into text and asked like a typed
question; for a voice note the reply starts with what was heard. In `npm run chat:try`: `file C:\folder\bill.jpg total?`

- **Privacy:** the file goes to OpenAI. Nothing is saved on disk here. Without a key, only text is read.
- They cannot run commands or approve a draft: that must be typed. A spoken "mat bhejo" does drop it. A photo or PDF can
  add a task, note or reminder if its caption asks for that, but never change or remove one.
- Files of strangers and blocked numbers, and anything sent during a pause, are not downloaded.
- A misheard word or an unreadable digit is possible: check amounts that matter.

What it guarantees:

- Only `CHAT_ALLOWED_NUMBERS` get an answer, and only people in `CHAT_CONTACTS` can be messaged.
  Other chats, groups and blocked numbers are dropped before their text is looked at. (WhatsApp still
  delivers those messages to the linked device; the service ignores them.)
- The AI cannot message anyone else. It can only change the tasks, notes and reminders of the person asking. Drafts are made and approved only by what a person types.
- While paused, only the replies to `/pause`, `/status` and the admin commands go out. Questions asked
  during a pause are not answered later.

Limits: private chats only; no videos, stickers or Office files. Messages older than 2 minutes (sent while it was offline) are
ignored, except `/pause`, which counts for 24 hours. Per person: 10 messages a minute, 30 questions an hour, 3 waiting. All sends share the
3-8 s delay and 10 per minute. Drafts and history are in memory, so a restart clears them; tasks and notes (100 each per person), reminders, planned messages and automatic answers (50
together) are in MongoDB and survive it. They only go out while the assistant runs: a late reminder says when it was
due, a message to a contact more than 15 minutes late is not sent and its author is told; the ERP
may keep every question and answer: tell staff. It stops
when WhatsApp logs it out or blocks it, and there is no Telegram alert for that: watch the terminal.

If it stops with `logged_out`: rename the `CHAT_AUTH_DIR` folder, run `npm run chat` and scan again. With
`blocked`, do not link again; check WhatsApp on the phone. Leave the collector and `AUTH_DIR` alone.

## Booking detection and samples

Each new message (from the groups or `/ingest`) is scored against keyword rules: a high score is
confirmed, a low score ignored, anything between goes to the LLM if enabled, otherwise to Review.
A booking the rules confirm but that lacks pickup or drop goes to Review. Duplicates (same
contact, matching pickup and drop, same trip time, within 24 h) are folded into the first booking
as an extra source.

**The rules in `backend/pipeline/rules.js` are placeholders.** They were written without any real
messages. Paste real ones (anonymise the numbers if you like) into `test/samples.json`, then
tune `rules.js` until the tests pass. One object per message:

```json
{
  "id": "s1",
  "note": "optional free text",
  "text": "the message exactly as posted",
  "receivedAt": "2026-11-20T09:15:00+05:30",
  "expected": { "isBooking": true, "pickup": "Delhi Airport T3", "drop": "Agra",
    "tripDateTime": "2026-11-21T06:00:00+05:30", "carType": "Sedan", "fare": 3500, "contact": "9876543210" },
  "duplicateOf": null
}
```

`isBooking` is required; leave out any other `expected` field you don't care about.
`duplicateOf` is the `id` of an earlier sample this one repeats. Include non-bookings too
(driver "car available" posts, chat). Run the sample-driven tests with:

```
node --test test/scorer.test.js test/extractor.test.js test/dedupe.test.js test/pipeline.test.js
```

## Alerts and retention

With Telegram enabled, the heartbeat (every 5 minutes) sends:

- one alert when no message has arrived from any target group for `HEARTBEAT_MINUTES` between
  08:00 and 23:00 IST (the night does not count), then nothing until a message arrives;
- one alert when WhatsApp has not been connected for `SESSION_DOWN_ALERT_MINUTES`, and one when
  it is back;
- the same two alerts for MongoDB, plus one (at most hourly) when the service cannot start because
  MongoDB is unreachable;
- an immediate alert for a stop status (`logged_out`, `replaced`, `blocked`, `needs_link`).

An alert Telegram did not accept is retried at the next check. With Telegram off, each alert
appears once as a `warn` line in the log and is not retried. The Status screen shows whether the groups are quiet and when
the last alert went out.

Retention deletes raw messages older than `RETENTION_DAYS` (default 30) at start and once a day;
`0` keeps them forever. Bookings are never deleted.

## Setup on Windows

1. Install Node.js 20 or newer (`node --version`).
2. MongoDB: either install MongoDB Community locally (connection string
   `mongodb://127.0.0.1:27017/bookings`) or create a free MongoDB Atlas cluster and copy its
   connection string.
3. In the project folder: `npm install`
4. Copy `.env.example` to `.env` and fill it in. The comments in it explain each value.
   - `API_TOKEN` and `SESSION_SECRET`: generate each with
     `node -p "require('crypto').randomBytes(32).toString('hex')"`.
   - **`AUTH_DIR`: set it to a folder outside OneDrive**, for example `AUTH_DIR=C:\wa-auth`.
     The auth folder gives full access to the WhatsApp account. This project lives in
     `OneDrive\Desktop`, so the default `./auth` would be uploaded to OneDrive.

Run every command from the project folder, in PowerShell or cmd (Git Bash may echo passwords).

## Link the WhatsApp number

Start the service (see [Run](#run)), log in and open **Setup**. Use a spare number that is already in your groups.

1. Press **Connect WhatsApp** and enter the admin password.
2. On the phone: WhatsApp > Linked devices > Link a device, and scan the QR code. If the dashboard is open on that same
   phone, use the 8-letter code instead (Link with phone number instead).
3. When it says Connected, tick the groups to read and save.

Anyone who sees the code can link the account, so it is only shown to the logged-in admin and never logged.
At start the service reads the current WhatsApp Web version from Baileys' GitHub, because WhatsApp refuses old ones
(error 405); without internet access to `raw.githubusercontent.com` linking can fail.

`npm run groups` still links in a terminal (service stopped) and prints `name | id` for every group.

## The Setup screen

| What | Notes |
|---|---|
| WhatsApp | Link, reconnect, and what went wrong |
| Groups to read | Tick and save; works from the next message |
| Send bookings to | Up to 5 numbers; 10-digit Indian numbers get +91. Ban risk, see [Outputs](#outputs) |
| Also forward every group message | The highest ban risk |
| Excel file | A full path on the computer the service runs on |

- **From the first save these settings replace the `.env` values** (`TARGET_GROUP_IDS`, `WHATSAPP_SEND_ENABLED`,
  `TARGET_NUMBER`, `FORWARD_ALL_MESSAGES`, `EXCEL_FILE`), also after a restart. They are stored in MongoDB.
- Linking, and any change to numbers, forwarding or the Excel file, asks for the admin password again. Ticking groups does
  not, unless every message is forwarded and a group is added. Wrong passwords count towards the login limit (5 in 15 minutes).
- With Telegram on, each of those changes sends an alert, so you notice one you did not make.
- Log out ends the session on every device; so does a new password.

## Find the group IDs

Only needed for `TARGET_GROUP_IDS` in `.env`: `npm run groups` prints `name | id`.

## Create the admin login

```
npm run create-admin
```

It asks for a username and password (needs MongoDB). There is exactly one admin.
To replace it (forgotten password): `npm run create-admin -- --reset`.

## Run

```
npm start
```

Then open `http://localhost:3000` (or your `PORT`) and log in.

## Tests

```
npm test
```

## Preview the dashboard without WhatsApp or MongoDB

```
node scripts/dev-real-api.js
```

Opens on `http://localhost:4020` with made-up data and a pretend WhatsApp that links by itself
(`DEV_WA_STATUS=needs_link` starts with nothing set up). `node scripts/mock-api.js` (port 4000) is a lighter one
without the Setup screen. Login: `admin` / `admin-password-123`.
Nothing in it is real.

## Deploy to Ubuntu with pm2

1. Install Node.js 20+, MongoDB, and pm2 (`npm install -g pm2`).
2. MongoDB: keep it bound to localhost (`bindIp: 127.0.0.1` in `/etc/mongod.conf`) and turn on
   authentication (`security.authorization: enabled`) with a user for this app. Put that user
   in `MONGODB_URI`.
3. Copy the project, run `npm install`, create `.env` with `NODE_ENV=production`.
4. Create the admin: `npm run create-admin`.
5. Link the number on the Setup screen once the service runs. Or copy a backed-up auth folder (see below) to `AUTH_DIR`.
6. Start from the project folder: `pm2 start ecosystem.config.cjs`, then `pm2 save` and
   `pm2 startup` so it survives reboots. It runs exactly one instance in fork mode. Never scale
   it up: a second instance opens a second WhatsApp connection on the same session.
7. Put nginx or Caddy in front for HTTPS. The app listens on `127.0.0.1:PORT` only.

Caddy (`/etc/caddy/Caddyfile`) gets the certificate itself and sends the client IP by default:

```
bookings.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

nginx (certificate from certbot):

```
server {
    listen 443 ssl;
    server_name bookings.example.com;
    ssl_certificate     /etc/letsencrypt/live/bookings.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/bookings.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

`POST /ingest` answers once the message has been through the pipeline. With the LLM on and a
backlog queued, that can take longer than nginx's default 60 s `proxy_read_timeout`; the client
then gets a 504 although the booking is still stored. Raise the timeout, and send a
`clientMessageId` so a retry is recognised.

The `X-Forwarded-For` line matters. The login limit counts failed passwords per client IP.
Without that header every visitor looks like the same IP, so 5 bad passwords from anyone lock
the admin out for 15 minutes.

Logs: `pm2 logs booking-collector`. At the default `LOG_LEVEL=info`, phone numbers are masked
and message text is not logged.

## Back up the auth folder

The auth folder (`AUTH_DIR`) is the linked session. Losing it means linking again; anyone who
copies it can read the groups as you.

- Back it up while the service is stopped (`pm2 stop booking-collector`), then start it again.
- Store the backup encrypted (for example `tar czf - wa-auth | gpg -c > wa-auth.tgz.gpg`).
  Never put it in a cloud-synced folder unencrypted.
- The service keeps `creds.backup.json` next to `creds.json` itself and uses it if `creds.json`
  is damaged. That is not a replacement for an off-machine backup.

If MongoDB is down when a message arrives, the message is saved to `spool/raw.jsonl` and stored
automatically once MongoDB is back. The same file keeps messages that were still being stored when the
service was stopped. Lines that can't be read are moved to
`spool/raw.rejected.jsonl` for you to look at.

## Re-link after a logout

Open Setup and press **Connect again**. The old session folder is renamed to `<AUTH_DIR>.old-<time>`, not deleted; delete
it once the new link works.

## What each stop status means

The service stops connecting to WhatsApp, logs one `fatal` line naming the status
(`pm2 logs booking-collector`) and sends a Telegram alert if Telegram is enabled. The web dashboard keeps running; `/health` reports the status as
`whatsapp.status`.

This section is about the collector. For the chat assistant see the end of [Chat assistant](#chat-assistant).

### logged_out

WhatsApp unlinked this device (removed from Linked devices on the phone, or the session expired).
Restarting does not help, the saved session is dead. Press Connect again on the Setup screen.
Also used when `creds.json` and `creds.backup.json` are both damaged: same fix.

### replaced

Another process or device opened this same session: a second copy of the service, or
`npm run groups` while the service was running. Stop the other one, then press Connect here on the Setup screen.
The link itself is kept.

### blocked

WhatsApp refused the account (403): it is restricted. Open WhatsApp on the phone and check what it says. Press Try again
on the Setup screen only once the phone works normally; it reuses the link.

### needs_link

No number is linked yet, or linking was cancelled or ran out of time. Open Setup and press Connect WhatsApp.

## Known gaps

- If the connection drops while WhatsApp is handing over a batch of messages, the library can
  drop that batch. The window is short; it is library behaviour.
- A message that cannot be decrypted is logged as a warning (`no readable content`) with its group
  and message ID. WhatsApp usually resends it; if not, it is missing.
- Telegram and WhatsApp can show one labelled "Possible repeat" copy after a timeout or a crash at
  the wrong moment (see [Outputs](#outputs)). An output still failing after 7 days is given up and
  counted as failed. Bookings whose outputs were already attempted before delivery tracking existed
  (no record of which outputs were enabled) are not retried.
- A stored message that did not finish the booking pipeline (restart, MongoDB error) is fed again
  at the next start or MongoDB reconnect, but only for 48 hours; older ones stay in Raw messages only.
- Messages longer than 4000 characters are classified from their first 4000 (the full text stays in
  Raw messages). A group name longer than 91 characters is cut in the booking source.
- The WhatsApp send queue and the pipeline queue live in memory; both are recovered after a restart
  (outbox retries, pipeline re-feed) within the limits above. Only the outputs not yet recorded as
  delivered are sent again; a WhatsApp message that was waiting in the queue is sent unlabelled.
- The `/ingest` rate limit is per process and in memory (a restart resets it).
