# Handover (updated 2026-12-22)

This repo is public: never put keys, phone numbers, company data or security findings in it, this file included.

## Where it stands

| Part | State |
|---|---|
| Booking collector | Built and reviewed, review findings fixed. Never run on a real WhatsApp number. Detection rules are placeholders until real messages are in `test/samples.json` |
| Chat assistant | Built and reviewed step by step. Runs in the terminal with real OpenAI on made-up data. Never run on a real WhatsApp number |
| Official Business API route | Built against Meta's documentation. Never run against Meta's servers |
| Addon connection | Built here. The matching `POST /v1/ai/whatsapp` is a local change in the Addon backend and is not in its repo yet |

Branch: `chat-assistant`, not merged into `main`.

## Try it in two minutes

```
npm install
npm run chat:try
```

Type `as admin`, then for example `kala dhaga kitna bacha hai` or `Ravi se friday tak payment lena hai`. Plain words
need `OPENAI_API_KEY` in `.env`; without it the `/` commands (`/help`) and keyword answers work. Nothing is kept
after `exit`.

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

1. Connect the Addon backend, first with a sample database, and check that each person sees only what their own
   permissions allow. In Addon, phone numbers must be trustworthy: the assistant uses them to know who is asking.
2. Fill in `CHAT_ALLOWED_NUMBERS` and `CHAT_ADMIN_NUMBERS` in `.env`, link a spare number (`npm run chat:standalone`)
   and try it with 2 or 3 people. Media download and delivery have only been run with stand-ins.
3. Have a native speaker check the Hindi replies in `backend/chat/language.js`.
4. For daily use, set up the official API (README, "On the official Business API") and read Meta's current terms on AI.
5. Collector: real sample messages first, then the detection rules.

Waiting for a decision: reading and summarising chats, replying inside other chats and groups, Google apps, a web page
for the team.

## Good to know when working on it

- `.env` is not in git. `.env.example` explains every value.
- Tests: `npm test`. `test/chat-random.test.js` lets random users loose on the bot; longer with `RUNS` and `STEPS`,
  one run again with `SEED`.
- Only `backend/whatsapp/send.js` may send; a test checks that.
- One running copy per number. Two copies could both work on the same reminder.
- Reminders and automatic answers go out only while the assistant runs.
