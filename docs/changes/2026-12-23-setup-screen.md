# Collector: Setup screen, stronger login, light and dark

## What and why
- **Setup screen.** Linking WhatsApp (QR or 8-letter code), groups, target numbers, forwarding and the Excel file are set
  on the dashboard and work without a restart, instead of in `.env` and a terminal.
- **Password again** for linking and for changes to where bookings go, so an unlocked computer is not enough.
- **Logout and a new password end every session.** Before, a copied cookie worked for up to 7 days.
- **Light and dark button**, remembered per browser.
- **Fix: WhatsApp refused every connection (405)**, because the WhatsApp Web version built into Baileys is too old. The
  current one is now read from Baileys' GitHub. This also concerns `npm run groups` and the chat assistant.

## Thought process
- The server alone decides what is valid and when the password is needed; the page only shows its answer.
- Settings are stored whole in one document and applied after storing. From the first save they win over `.env`, so there is
  one place to look.
- WhatsApp is only contacted for a code after Connect is pressed; an unused code ends by itself.
- Old session folders are renamed, never deleted.

## Known limits
- No number has been linked yet; the QR code was received from WhatsApp, the pairing code only tested with a fake.
- After this update everyone has to log in once more.
- "Last message sent" per number is kept in memory, so it is empty after a restart until the next send.
- Two people saving at the same time: the last save wins.
