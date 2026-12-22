# Chat assistant: the official WhatsApp Business API

## What
- `backend/chat/cloud.js`: Meta's webhook in (checked against Meta's signature), Graph API out.
- `backend/chat/official.js`: `npm run chat:official`. `setup.js` holds what it shares with `index.js`.
- `whatsapp/send.js`: the queue can hand a message to a `transmit` function instead of the socket.
- `bot.js`: tells the author when Meta refuses a message to a contact, at once or later.

## Why
A linked device can be banned for automated replies, whatever the care taken. The official API is the
only route where a bot is allowed.

## How
Incoming webhook messages are turned into the shape `bot.js` already reads, so every rule (approved
numbers, drafts, pause, block, limits) is the same code on both routes.

## Thought process
- **Signature before anything else.** The webhook address is public; only Meta has the app secret.
- **Answer 200 first, work after.** Meta repeats slow calls; the bot already drops repeats by message id.
- **No templates.** They need Meta's approval and are paid; the trial is staff asking questions, which
  never needs one. The 24-hour rule is reported to the author instead of hidden.
- **Listens on this machine only.** The tunnel or proxy that adds https runs on the same machine.

## Known limits
- Never run against Meta's real API: checked with a fake Graph API and real signed webhook calls.
- The token expires (60 days per Meta's guide); the assistant then tells staff to call an admin.
- The Graph API version is fixed in `cloud.js` and has to be raised when Meta retires it.
