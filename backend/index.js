import { configLoaded } from './config-guard.js' // first: a malformed .env value is one fatal line
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import mongoose from 'mongoose'
import { config } from './config.js'
import { logger, quietConsole, maskPhone } from './logger.js'
import { Admin, Booking, RawMessage, IngestKey, Settings } from './models.js'
import { createApp } from './http/server.js'
import { toBooking, releaseIngestKeys } from './http/routes.js'
import { startWhatsApp, waState, flushCreds, getSock, getLink, isLinking, closeWhatsApp, linkWhatsApp, cancelLink, listGroups } from './whatsapp/connection.js'
import {
  attachCapture, loadGroupNames, seedGroupNames, groupNames, lastMessageAt, replaySpool, setPipeline, setForwardTo, setTargetGroups, feedUnprocessed, stopCapture,
} from './whatsapp/capture.js'
import { createSender } from './whatsapp/send.js'
import { createLlm } from './pipeline/llm.js'
import { createPipeline } from './pipeline/index.js'
import { createTelegram } from './outputs/telegram.js'
import { createSheets } from './outputs/sheets.js'
import { createOutputs } from './outputs/index.js'
import { createHeartbeat } from './jobs/heartbeat.js'
import { createRetention } from './jobs/retention.js'
import { createOutbox } from './jobs/outbox.js'
import { createForwarder } from './jobs/forward.js'
import { createExcelFile } from './jobs/excel.js'
import { createSettings } from './settings.js'

configLoaded()

if (!config.mongoUri) {
  logger.fatal('MONGODB_URI is not set. Copy .env.example to .env and fill it in.')
  process.exit(1)
}
for (const [name, value] of [['API_TOKEN', config.apiToken], ['SESSION_SECRET', config.sessionSecret]]) {
  if (value.length < 32) {
    logger.fatal(`${name} is missing or shorter than 32 characters. See .env.example for how to generate one.`)
    process.exit(1)
  }
}

// The factories throw on a misconfigured enabled output or LLM: fail before connecting anything.
let telegram, sender, outputs, llm
try {
  telegram = createTelegram(config, { fetch, logger })
  sender = createSender(config, { getSock, logger })
  outputs = createOutputs({ telegram, sheets: createSheets(config, { fetch, logger }), sender, logger })
  llm = createLlm(config, { fetch, logger })
} catch (err) {
  logger.fatal(`${err.message}. See .env.example.`)
  process.exit(1)
}
// One onConfirmed for the pipeline and the dashboard's confirm: sends, records per-output delivery,
// and the outbox job retries what is missing. Outputs get the API booking shape on both paths.
const outbox = createOutbox({ Booking, outputs, logger })
const pipeline = createPipeline({ Booking, llm, onConfirmed: (doc) => outbox.deliver(toBooking(doc)), logger })
// Set before the first spool replay below, so replayed messages are processed too.
setPipeline((msg) => pipeline.processMessage(msg))
let excel = null
// What the dashboard's Setup screen can change; put to work here, at start and after every save.
const settings = createSettings({
  Settings,
  initial: {
    targetGroupIds: config.targetGroupIds,
    targetNumbers: config.whatsappSendEnabled ? config.targetNumber.split(',').filter(Boolean) : [],
    forwardAll: config.forwardAllMessages,
    excelFile: config.excelFile,
  },
  async apply({ targetGroupIds, targetNumbers, forwardAll, excelFile }) {
    setTargetGroups(targetGroupIds)
    sender.configure({ whatsappSendEnabled: targetNumbers.length > 0, targetNumber: targetNumbers.join() })
    setForwardTo(forwardAll ? sender.numbers.map((n) => n.name) : null)
    if (sender.enabled) logger.warn({ to: targetNumbers.map(maskPhone), allMessages: forwardAll }, 'booking alerts are also sent from the linked WhatsApp number')
    if (excelFile !== (excel?.file ?? '')) {
      await excel?.stop()
      excel = excelFile ? createExcelFile({ Booking, file: excelFile, logger }) : null
      excel?.start()
    }
    if (waState.status === 'open') await loadGroupNames(getSock())
  },
})
const forwarder = createForwarder({ RawMessage, numbers: () => (settings.get().forwardAll ? sender.numbers : []), logger })
// A stop status alerts at once instead of at the next 5-minute heartbeat check.
const waHandlers = { onSocket: attachCapture, onOpen: loadGroupNames, onStop: () => heartbeat.check(), webLink: true }
const heartbeat = createHeartbeat({
  config,
  // Newest stored message from MongoDB, so a restart does not reset the quiet clock.
  getLastMessageAt: async () =>
    (await RawMessage.findOne({ groupId: { $in: config.targetGroupIds } }, { timestamp: 1 }).sort({ timestamp: -1 }).lean())?.timestamp ?? null,
  getWaStatus: () => waState,
  isDbUp: () => mongoose.connection.readyState === 1,
  alert: telegram.enabled ? telegram.send : null, // Telegram off: alerts are logged once, not retried
  logger,
})
const retention = createRetention({ RawMessage, config, logger })

// MongoDB down at start: pm2 restarts the service in a loop, so the time of the last alert is kept in a
// file and the alert is sent at most once an hour. (While running, the heartbeat job watches MongoDB.)
const mongoAlertFile = path.join(path.dirname(config.spoolFile), 'mongo-alert')
async function alertMongoDown() {
  try {
    const last = await fs.stat(mongoAlertFile).catch(() => null)
    if (!telegram.enabled || (last && Date.now() - last.mtimeMs < 3600_000)) return
    if ((await telegram.send('The booking collector cannot start: MongoDB is unreachable. Messages are not being captured.')) !== true) return
    await fs.mkdir(path.dirname(mongoAlertFile), { recursive: true, mode: 0o700 })
    await fs.writeFile(mongoAlertFile, '')
  } catch (err) {
    logger.error({ err }, 'could not send the MongoDB alert')
  }
}

try {
  await mongoose.connect(config.mongoUri)
} catch (err) {
  // Never log MONGODB_URI (it can hold a password); strip credentials from any URL in the reason too.
  logger.fatal(`MongoDB is unreachable (${err.name}: ${String(err.message).replace(/\/\/[^/@\s]*@/g, '//***@')}). Check MONGODB_URI and that MongoDB is running.`)
  await alertMongoDown()
  process.exit(1)
}
logger.info('mongodb connected')
await fs.rm(mongoAlertFile, { force: true }).catch(() => {}) // the next outage alerts again
try {
  if (await settings.load()) logger.info('using the settings saved on the dashboard (Setup), not the .env values')
} catch (err) {
  logger.fatal({ err }, 'could not load the settings saved on the dashboard')
  process.exit(1)
}
// Now and after every reconnect: store messages spooled during a MongoDB outage, then re-feed
// stored messages that never finished the booking pipeline (restart, MongoDB error mid-pipeline).
const recover = () => replaySpool().then(() => feedUnprocessed())
recover()
for (const ev of ['connected', 'reconnected']) mongoose.connection.on(ev, recover)
await seedGroupNames()
try {
  await releaseIngestKeys(IngestKey) // /ingest keys orphaned by the last stop; else their retries get 409 for 7 days
} catch (err) {
  logger.fatal(`MongoDB error while freeing /ingest keys at start (${err.name}). Check MongoDB and restart.`)
  process.exit(1)
}

// HTTP first and independent of WhatsApp: if the session stops, the dashboard still shows why.
const app = createApp({
  models: { Admin, Booking, RawMessage, IngestKey },
  config,
  getHealthState: () => ({ whatsapp: waState, groupNames, lastMessageAt, heartbeat: heartbeat.state(), outputs: outputs.status(),
    outputCounts: async () => ({ ...(await outbox.counts()), ...(await forwarder.counts()) }),
    forwardAll: settings.get().forwardAll, excel: excel?.state() ?? null }),
  onConfirmed: (booking) => outbox.deliver(booking),
  pipeline,
  logger,
  setup: {
    settings,
    whatsapp: () => ({ ...waState, number: waState.status === 'open' ? getSock()?.user?.id?.split(/[:@]/)[0] ?? null : null }),
    getLink,
    isLinking,
    link: (phone) => linkWhatsApp(waHandlers, phone),
    cancel: cancelLink,
    groups: listGroups,
    groupName: (id) => groupNames.get(id),
    sent: () => sender.lastSends(),
    excel: () => excel?.state() ?? null,
    excelExample: path.join(os.homedir(), 'Documents', 'bookings.xlsx'),
    // No numbers or paths in the alert, only what kind of thing changed.
    changed(what) {
      logger.warn({ what }, 'setup changed on the dashboard')
      if (telegram.enabled) telegram.send(`Setup was changed on the dashboard: ${what}. If this was not you, change the admin password.`)
    },
  },
})
const server = app.listen(config.port, config.host, () => {
  logger.info({ host: config.host, port: config.port, outputs: outputs.status() }, 'http listening')
  heartbeat.check() // so /health has the quiet state before the first 5-minute tick
  heartbeat.start()
  retention.start()
  outbox.start()
  forwarder.start()
})
server.on('error', (err) => {
  logger.fatal({ err }, 'http server failed')
  process.exit(1)
})

// Never call sock.logout() here: that would unlink the device.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    closeWhatsApp() // first, so no message arrives after MongoDB is gone; a plain close, not a logout
    await stopCapture() // WhatsApp will not resend what it already handed over
    heartbeat.stop()
    retention.stop()
    outbox.stop()
    forwarder.stop()
    excel?.stop()
    // Unsent ones stay undelivered on their bookings; the outbox sends them after the restart.
    if (sender.pending?.()) logger.warn({ dropped: sender.pending() }, 'whatsapp sends still queued at shutdown were dropped')
    await flushCreds() // a cut creds.json write would cost the session
    await new Promise((resolve) => server.close(resolve))
    await mongoose.disconnect().catch(() => {})
    process.exit(0)
  })
}

quietConsole()
await startWhatsApp(waHandlers)
