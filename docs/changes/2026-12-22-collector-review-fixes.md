# Collector: fixes from the review

## What and why
- **Alerts lost after a crash.** `confirmed` and the outputs claim (`outputsSentAt`) were two writes. If
  MongoDB or the process failed between them, the booking was confirmed and nobody was told. They are now
  one write, in the pipeline (new and promoted bookings) and in the dashboard's confirm; the outbox already
  retries anything claimed and not delivered.
- **Messages lost at shutdown.** WhatsApp does not resend what it has handed over. Messages not stored yet
  now go to the spool file and are replayed at the next start.
- **Spool replay** stopped after a copy left by a crash; newer messages waited for the next reconnect.
- **Wrong trip details.** "tonight 1 am" is the coming night; other stated times more than an hour in the
  past are left empty; "24/7 service" is not 24 July; "Pickup time" is not a place.
- **Duplicates with the LLM on.** Car types are compared ignoring case, spaces and dashes.
- **MongoDB outages were silent.** Telegram alert when it is down, when it is back, and when it stops the start.
- **Dashboard.** Groups no longer show Quiet at 08:00; Bookings and Raw reload after a decision or undo.
- **HOST** defaults to 127.0.0.1 everywhere. It was open to the whole network in development.
- **Packages.** mongoose 9.13.6; exceljs keeps its version but gets patched `unzipper` and `uuid`.

## Thought process
- Shutdown does not wait for MongoDB, because MongoDB being down is a common reason to restart. The spool
  replay is an upsert, so a message stored twice is harmless.
- An undo that lands before the first alert goes out is caught by the outbox: it checks `confirmed` when it
  counts the attempt.
- Where the text can be read two ways ("cabs 24/7, 6 am"), the time stays empty instead of guessed.

## Known limits
- Bookings confirmed before this change whose claim was lost are not found and re-sent.
- A hard kill (power cut, `kill -9`) can still lose a message being written at that moment.
