# Chat assistant: ask the ERP from WhatsApp

## What
- `backend/chat/`: a second service, `npm run chat`. `settings.js` checks the settings, `state.js` keeps
  the pause and block switches, `erp.js` calls the ERP, `bot.js` decides what each message does.
- `backend/whatsapp/send.js`: the queue is shared code now, with a second sender for the assistant.
  The collector's sender behaves as before.
- `backend/whatsapp/connection.js`: the stop messages name the right link command.
- `ChatState` model, `CHAT_*` and `ERP_*` settings, README section, tests.
- Needs `POST /v1/ai/whatsapp` in the ERP backend.

## Why
Staff want stock and order answers without opening the ERP. Sending on WhatsApp is risky, so drafts,
pause and block come with the first version, not later.

## How
1. A private message arrives. The sender's number is checked first; unapproved and blocked chats are
   dropped before their text is looked at.
2. A question goes to the ERP with the phone number. The ERP finds the user and answers with that user's
   permissions.
3. `/message Name: text` makes a draft. It is sent only when its author has been shown it and replies `send`.
4. Every send asks "may this number receive?" when queued and again right before it leaves.

## Thought process
- **Separate process and number.** A ban or crash of the assistant must not stop booking capture.
- **Commands instead of letting the AI send.** Text in a stock record or a question can trick a model;
  it cannot type `send` in the author's chat.
- **Switches fail towards silence.** Pause and block apply even if saving fails; resume and unblock need the save.
- **The ERP does the permission check**, because it already has it for `/ai-assistant`.

## Known limits
- Baileys is unofficial: the number can be banned. For daily use, move to the WhatsApp Business API;
  only `whatsapp/` and `chat/index.js` would change.
- Drafts, history and rate limits are in memory, for one process.
- No alert when the session drops, other than the log.
- Never run against a real WhatsApp number yet.
- The assistant trusts the phone numbers stored in the ERP to know who is asking.

## Standalone mode and random users
- `scripts/chat-standalone.js` runs the assistant on sample data, without the ERP. The bot is unchanged: only the
  address it asks is another one.
- Random users found a bug that the written cases had missed: `cancel` was ignored while paused or over the
  message limit, so a later `send` still delivered the dropped draft. `cancel` now always drops it.

## "Message yourself"
- The owner can link their own number and use the assistant in their chat with themselves. No new setting: it
  works when the linked number is an approved one.
- WhatsApp hands the assistant's own messages back to it there, so it signs them and skips signed ones. A
  signature, not a list of ids in memory, so a restart cannot start a loop.
