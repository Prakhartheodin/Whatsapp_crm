# Handover (updated 2026-12-23)

This repo is public: never put keys, phone numbers, company data or security findings in it, this file included.

## Where it stands

| Part | State |
|---|---|
| Booking collector | Built and reviewed. Starts on a local MongoDB and receives a real QR code from WhatsApp, but no number has been linked yet. Detection rules are placeholders until real messages are in `test/samples.json` |
| Setup screen and login | Built. Links WhatsApp and sets groups, target numbers, forwarding and the Excel file without a restart. One admin, no registration |
| Several numbers, forward every message, automatic Excel file | Built, off until set on Setup. Never sent on real WhatsApp, never tried with a real OneDrive folder |
| Chat assistant | Built and reviewed step by step. Runs in the terminal with real OpenAI on made-up data. Never run on a real WhatsApp number |
| Official Business API route | Built against Meta's documentation. Never run against Meta's servers |
| ERP connection | Built here. The matching `POST /v1/ai/whatsapp` is a local change in the ERP backend and is not in its repo yet |

Everything is on `main`.

## Try it in two minutes

```
npm install
npm run chat:try
```

Type `as admin`, then for example `kala dhaga kitna bacha hai` or `Ravi se friday tak payment lena hai`. Plain words
need `OPENAI_API_KEY` in `.env`; without it the `/` commands (`/help`) and keyword answers work. Nothing is kept
after `exit`.

## Start the collector

1. MongoDB must be running. `.env` needs `MONGODB_URI`, `API_TOKEN` and `SESSION_SECRET`.
2. `npm run create-admin` once for the login (`npm run create-admin -- --reset` for a new password).
3. `npm start`, open `http://localhost:3000`, log in, open **Setup**, press **Connect WhatsApp** and scan the code.
4. Tick the groups and save. Start with one group and only the Excel file: that sends nothing.

From the first save, Setup wins over the group, number, forwarding and Excel values in `.env`. It collects only while
it runs. Details: [setup screen](changes/2026-12-23-setup-screen.md),
[forwarding and Excel](changes/2026-12-23-collector-forward-excel.md).

## What the assistant can do

Stock and order questions, tasks with a daily summary, notes, reminders (also "until done"), messages to approved
contacts after a typed `send`, automatic answers at a set time, web search, voice notes, photos and PDFs. In English,
Hindi and Hinglish. Commands and limits: [README, Chat assistant](../README.md#chat-assistant).

## Decisions, and why

- **Spare number or official API.** WhatsApp can ban numbers that run an unofficial client. No tricks to hide the automation.
- **Nothing goes to another person without a typed approval.** The AI has no tool that can message anyone.
- **The code words every result**, not the AI, so a reply never claims something that did not happen.
- **Unclear times are asked about, never guessed.** Hindi in Roman letters is matched by sound.
- **No web search on the official API**, because Meta restricts general AI assistants there.
- **Other people's chats are not read.** That would send their messages to an AI company: the owner decides first.

## Next steps, in order

1. Connect the ERP backend, first with a sample database, and check that each person sees only what their own
   permissions allow. In the ERP, phone numbers must be trustworthy: the assistant uses them to know who is asking.
2. Fill in `CHAT_ALLOWED_NUMBERS` and `CHAT_ADMIN_NUMBERS` in `.env`, link a spare number (`npm run chat:standalone`)
   and try it with 2 or 3 people. Media download and delivery have only been run with stand-ins.
3. Have a native speaker check the Hindi replies in `backend/chat/language.js`.
4. For daily use, set up the official API (README, "On the official Business API") and read Meta's current terms on AI.
5. Collector: link a spare number on Setup and check one group with the Excel file. Then 20 to 30 real messages (phone
   numbers changed) for the detection rules, and only then sending to numbers.

Waiting for a decision: Google Sheets or Excel Online on the Setup screen, a 6-digit login code if the dashboard is opened
outside the office computer, reading and summarising chats, replying inside other chats and groups, Google apps, a web page
for the team.

## Good to know when working on it

- `.env` is not in git. `.env.example` explains every value.
- Tests: `npm test`. `test/chat-random.test.js` lets random users loose on the bot; longer with `RUNS` and `STEPS`,
  one run again with `SEED`.
- Only `backend/whatsapp/send.js` may send; a test checks that.
- Baileys' built-in WhatsApp Web version gets refused (405), so the current one is read from GitHub when connecting.
- One running copy per number. Two copies could both work on the same reminder.
- Reminders and automatic answers go out only while the assistant runs.
