// The chat assistant: its own process and its own WhatsApp number, separate from the booking collector.
// Run it with `npm run chat`; the first run shows the QR code to link the number.
import { configLoaded } from '../config-guard.js' // first: a malformed .env value is one fatal line
import mongoose from 'mongoose'
import { downloadMediaMessage } from 'baileys'
import { config } from '../config.js'
import { logger, quietConsole } from '../logger.js'
import { startWhatsApp, closeWhatsApp, flushCreds, getSock } from '../whatsapp/connection.js'
import { createChatSender } from '../whatsapp/send.js'
import { chatSetup } from './setup.js'
import { createBot } from './bot.js'
import { collect } from './media.js'

configLoaded()

const { settings, state, ask, jobs, tasks, notes, think, search, read } = await chatSetup()

// This process links the assistant's own number, always by QR: the pairing number is the collector's.
config.authDir = config.chatAuthDir
config.pairingPhoneNumber = ''

const sender = createChatSender(state.mayReceive, { getSock, logger })
// The linked account itself. Its number must be in CHAT_ALLOWED_NUMBERS to use the "Message yourself" chat.
const self = () => {
  const user = getSock()?.user
  const number = user?.id?.split(/[:@]/)[0]
  return number ? { number, lid: user.lid?.replace(/:\d+@/, '@') } : null
}
const media = read && {
  read,
  // WhatsApp deletes old files; the phone is then asked to upload it again.
  download: async (m, max) => collect(await downloadMediaMessage(m, 'stream', {}, { logger, reuploadRequest: getSock().updateMediaMessage }), max),
}
const bot = createBot({ settings, state, sender, ask, jobs, tasks, notes, think, search, media, logger, self })
jobs.start(bot)

let stopping = false
async function shutdown(code) {
  if (stopping) return
  stopping = true
  jobs.stop()
  closeWhatsApp() // a plain close, not a logout: the number stays linked
  if (sender.pending()) logger.warn({ dropped: sender.pending() }, 'replies still queued at shutdown were dropped')
  await flushCreds()
  await mongoose.disconnect().catch(() => {})
  process.exit(code)
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => shutdown(0))

quietConsole()
logger.info({ staff: settings.allowed.size, contacts: settings.contacts.size, paused: state.paused }, 'chat assistant starting')
await startWhatsApp({
  linkCommand: 'npm run chat',
  onSocket: (sock) => sock.ev.on('messages.upsert', (batch) =>
    bot.onMessages(batch, (lid) => sock.signalRepository.lidMapping.getPNForLID(lid))),
  onStop: () => shutdown(1), // logged out, blocked or replaced: nothing left to do until a person looks
})
