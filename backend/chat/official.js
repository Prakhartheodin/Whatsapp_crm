// The chat assistant on WhatsApp's official Business API: `npm run chat:official`.
// Same assistant as index.js (the linked device); only the way messages come in and go out differs.
import { configLoaded } from '../config-guard.js' // first: a malformed .env value is one fatal line
import http from 'node:http'
import mongoose from 'mongoose'
import { logger } from '../logger.js'
import { createChatSender } from '../whatsapp/send.js'
import { chatSetup, fatal } from './setup.js'
import { cloudSettings, createCloud } from './cloud.js'
import { createBot } from './bot.js'

configLoaded()

let cloud
try {
  cloud = cloudSettings(process.env)
} catch (err) {
  fatal(`${err.message}. See .env.example.`)
}
// Meta allows free text only within 24 h of a person's last message; the hour is a margin.
// No web search here: Meta does not allow general AI assistants on the official API, only a business's own subjects.
const { settings, state, ask, jobs, tasks, notes, think, read } = await chatSetup({ maxAheadMs: 23 * 3600_000 })
const api = createCloud(cloud, { fetch, logger })
// No 3-8 s delay: that makes a linked device look human, and the official API needs no disguise.
const sender = createChatSender(state.mayReceive, { transmit: api.transmit, humanDelay: false, logger })
const bot = createBot({ settings, state, sender, ask, jobs, tasks, notes, think, media: read && { read, download: api.download }, logger })
jobs.start(bot)

const server = http.createServer(api.handler({
  onMessages: (batch) => bot.onMessages(batch, async () => null),
  onFailed: (number, why) => bot.undelivered(number, why),
}))
server.on('error', (err) => fatal(`The webhook could not listen on port ${cloud.port} (${err.code}). Set WA_CLOUD_PORT to a free port.`))
// This machine only: the tunnel or reverse proxy that gives Meta an https address runs here too.
server.listen(cloud.port, '127.0.0.1', () => {
  logger.info({ port: cloud.port, staff: settings.allowed.size, contacts: settings.contacts.size, paused: state.paused },
    'chat assistant (official API) is listening on /webhook')
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (sender.pending()) logger.warn({ dropped: sender.pending() }, 'replies still queued at shutdown were dropped')
    jobs.stop()
    server.close()
    await mongoose.disconnect().catch(() => {})
    process.exit(0)
  })
}
