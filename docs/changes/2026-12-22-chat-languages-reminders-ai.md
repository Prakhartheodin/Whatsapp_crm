# Chat assistant: Hindi and Hinglish, reminders, AI answers

## What
- Reminders (`/remind`), planned messages (`/message Name, time: text`), `/list`, `/delete`.
- Times, approvals and everyday replies in English, Hindi and Hinglish.
- Real AI answers on the sample data when `OPENAI_API_KEY` is set.

## Why
Staff in India write all three, often in one message, and Hindi in Roman letters has no fixed spelling. The first
version read "saade 9 baje" (9:30) as 9:00 and "roz" (daily) as once, without saying so.

## How
- `chat/when.js` turns a phrase into a few known words, then a strict grammar reads it. Roman Hindi is compared by
  sound. One unknown word refuses the whole phrase. The calendar is still the booking extractor's.
- `chat/jobs.js` keeps jobs in MongoDB (`chat_jobs`), marked before a send, so a crash never repeats a message to a
  contact. A reminder to its author may repeat: a double reminder is better than none.
- `chat/language.js` holds the replies and the words that approve or drop a draft.
- `chat/ai.js` asks OpenAI. It was later split into a "brain" and the sample answers: see chat-tasks-notes-web.

## Thought process
- A spelling list was tried first and is never complete. Matching by sound covers spellings nobody listed; English
  words that sound the same ("phone" and paune) are on an exception list.
- Approving is narrow and dropping is wide, because a sent message cannot be taken back.
- The AI passes on the time as words and `when.js` reads them, so a wrong date from the AI is refused or visible.

## Known limits
- One process per number: two running copies could both work on the same job after a restart.
- Not built: "next monday", and fixed replies in other Indian languages.
