# Chat assistant: voice notes, photos and PDFs

## What
Staff can send a voice note, a photo or a PDF instead of typing. Works on the linked device, the official API and in
`npm run chat:try`.

## Why
Many people would rather speak than type, and bills and packing lists arrive as photos and PDFs.

## How
- `chat/media.js` checks kind and size, downloads into memory and turns the file into text with OpenAI. The text then
  takes the path of a typed question, so pause, block and the hourly limit apply, and the ERP needs no change.
- `chat/cloud.js` fetches media from Meta. The access token only ever goes to Meta's own addresses.
- `agreeWhen` in `chat/when.js`: the AI also passes on the person's exact time words, and those decide the clock time.

## Thought process
- Speech is misheard and a photo can contain any text, so neither may approve a draft or run a command. Dropping a
  draft by voice is allowed: the safe direction.
- What was heard is shown above the answer, so a mistake is noticed.
- The AI turned "paune das" (9:45) into 9:30, so it no longer does that sum alone. When its time and the person's words
  cannot be matched, the assistant asks.
- Two AI calls per file instead of one: slower by about two seconds, but one path for every kind of question.
