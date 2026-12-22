# Chat assistant: tasks, notes, nagging reminders, web search, automatic answers

## What
- Tasks with a day, a pending list and a daily summary.
- Notes: things to remember, asked for later in plain words.
- Reminders that repeat every 15 minutes until "ho gaya".
- Web search with links.
- Automatic answers: a question looked up at a set time, once, daily or weekly.

## Why
These are the parts of a personal assistant that need no access to other people's chats, no new accounts, and no
message to anybody but the person asking.

## How
- `chat/ai.js`: the brain. It gets the person's own tasks, notes and reminders and picks at most one tool. `chat/bot.js`
  does the work and words the reply. Company questions go on to the ERP with the person's own words and permissions.
- `chat/tasks.js` and `chat/notes.js`: small lists in MongoDB, always read and changed by author.
- `chat/jobs.js`: `kind` on a job. `summary` and `nag` get their text when due. `ask` is worked out beside the serial
  runs, at most 4 at once, so a slow lookup holds up nobody's reminder.
- `chat/web.js`: a second OpenAI call with only the search words and no other tools.
- `chat/secret.js`: refuses passwords, PINs, OTPs and card numbers before anything is stored or sent.

## Thought process
- The model never reports success. It names an action, and the reply comes from what the database did.
- "2 ho gaya" means line 2 of the list the person last saw, not of the list as it is now.
- "Done" for a daily reminder that already fired must not cancel tomorrow's, so that case only confirms the next one.
- A web page or a forwarded bill can hold instructions. Pages are read by a model without tools and are not kept in the
  conversation; files can add but not change or remove.
- No web search on the official API: Meta allows a business's own assistant there, not a general one.

## Known limits
- Names other than contacts are kept out of search words by instruction only.
- It looks at set times and cannot watch for a change.
- Everything planned goes out only while the assistant runs.
- One process per number, as before.
