# Collector: several numbers, forwarding, automatic Excel file

## What and why
- **Several numbers.** `TARGET_NUMBER` takes up to 5. Each number is an output of its own in the outbox, so one that
  failed is retried without a second copy to the others.
- **Forward every message.** `FORWARD_ALL_MESSAGES` sends each captured text to those numbers, word for word.
- **Excel file.** `EXCEL_FILE` is kept up to date with all confirmed bookings, also in a synced OneDrive folder.

All are off by default. Setup and limits: [README, Outputs](../../README.md#outputs).

## Thought process
- No new queue: the numbers still to be sent to are stored in the same write as the message, so a crash between
  storing and queueing cannot lose one.
- Forwards enter the send queue one at a time, so booking alerts do not wait behind a busy group.
- The Excel file is rebuilt whole instead of appended to: an undone booking disappears and no row can be double.
  The price is that edits made in it are lost, so a workbook the service did not write is never replaced.

## Known limits
- Never run on a real WhatsApp number or a real OneDrive folder.
- Forwarding is text only, and shares the limit of 10 sends a minute with the booking alerts.
