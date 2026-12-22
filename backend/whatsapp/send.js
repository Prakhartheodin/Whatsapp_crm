import { setTimeout as delay } from 'node:timers/promises'

// THE ONLY place in this codebase allowed to send on the WhatsApp socket (test/send.test.js enforces it).
// Two kinds of sender, built on the same queue code. A process has only one of them, so each service
// has its own queue and its own limit (random 3-8 s delay, max 10 per minute):
// - createSender: booking alerts, off by default, only to TARGET_NUMBER (the collector, backend/index.js)
// - createChatSender: the chat assistant, only to numbers its `mayReceive` accepts (backend/chat/)
const MAX_PER_MINUTE = 10
const MAX_QUEUE = 100

// Process-wide, so the limit and the queue cannot be bypassed with a second sender.
const sentAt = [] // times of the sends in the last 60 s
let pending = 0
let chain = Promise.resolve()
let created = false

/** Test-only: forget the process-wide sender state. Never call from service code. */
export function resetSenderForTests() {
  sentAt.length = 0
  pending = 0
  chain = Promise.resolve()
  created = false
}

/** One enabled sender per process, so the limit and the queue are really shared. */
function claim(name) {
  if (created) throw new Error(`${name}: an enabled WhatsApp sender already exists in this process; reuse it`)
  created = true
}

/** The queue: strictly sequential, FIFO. `mayStart` is re-checked right before the socket call. */
function createQueue({ getSock, logger, sleep = delay, random = Math.random, now = () => new Date(), transmit, humanDelay = true }) {
  async function deliver(jid, text, { onStart, mayStart }) {
    if (mayStart && !mayStart()) return false // paused or blocked meanwhile: do not hold up the queue
    for (;;) {
      const t = now().getTime()
      while (sentAt.length && t - sentAt[0] >= 60_000) sentAt.shift()
      if (sentAt.length < MAX_PER_MINUTE) break
      await sleep(60_000 - (t - sentAt[0]))
    }
    // Every send is preceded by the random delay, also after a limit wait (no fixed spacing).
    if (humanDelay) await sleep(3000 + Math.min(Math.max(Number(random()) || 0, 0), 1) * 5000)
    const sock = transmit ? null : getSock()
    if (!transmit && !sock?.ws?.isOpen) {
      logger.warn('whatsapp send skipped: socket not open')
      return false
    }
    try {
      await onStart?.() // the caller's "send started" mark; if it cannot be written, do not send
    } catch (err) {
      logger.warn({ err }, 'whatsapp send not started: onStart failed')
      return false
    }
    // No await between this check and the send: a pause or block that came while queued still counts.
    if (mayStart && !mayStart()) {
      logger.info('whatsapp send dropped: paused or blocked while it was queued')
      return false
    }
    sentAt.push(now().getTime())
    try {
      // The official Business API (chat/cloud.js) instead of the linked device: true, or { refused: why }.
      if (transmit) return await transmit(jid.split('@')[0], String(text))
      // linkPreview: null -> Baileys never fetches URLs that group members wrote.
      await sock.sendMessage(jid, { text: String(text), linkPreview: null })
      return true
    } catch (err) {
      // It may have gone out before the error: unknown, so a retry is labelled as a possible repeat.
      logger.error({ err }, 'whatsapp send failed (outcome unknown)')
      return 'unknown'
    }
  }

  return function enqueue(jid, text, options = {}) {
    if (pending >= MAX_QUEUE) {
      logger.warn('whatsapp send queue full; message dropped')
      return Promise.resolve(false)
    }
    pending++
    const p = chain.then(() => deliver(jid, text, options)).finally(() => { pending-- })
    chain = p.catch(() => {})
    return p
  }
}

/**
 * send(text) -> Promise<true | false | 'unknown'>: sent, not sent (skipped), or sendMessage threw (may have gone out).
 * There is no recipient parameter: the recipient is fixed at start-up. At most one enabled
 * sender per process: build it once and keep `getSock` pointing at the current socket.
 */
export function createSender(config, deps) {
  if (!config.whatsappSendEnabled) {
    return Object.freeze({
      enabled: false,
      send: async () => { throw new Error('WhatsApp sending is disabled (WHATSAPP_SEND_ENABLED=false)') },
    })
  }
  const digits = String(config.targetNumber ?? '')
  if (!/^\d{8,15}$/.test(digits)) throw new Error('TARGET_NUMBER: required when WHATSAPP_SEND_ENABLED=true (digits only, with country code)')
  claim('createSender')
  const enqueue = createQueue(deps)
  return Object.freeze({
    enabled: true,
    /** Messages waiting or being sent (lost if the process stops now). */
    pending: () => pending,
    /** onStart: optional, awaited right before the socket call (after the queue wait and the delay). */
    send: (text, { onStart } = {}) => enqueue(`${digits}@s.whatsapp.net`, text, { onStart }),
  })
}

/**
 * The chat assistant's sender: send(number, text, { control }) -> true | false | 'unknown', as above
 * (with deps.transmit, the official API, also { refused: why }; deps.humanDelay false drops the 3-8 s delay).
 * `mayReceive(number, { control })` is asked twice: when queued and again right before the socket call.
 */
export function createChatSender(mayReceive, deps) {
  claim('createChatSender')
  const enqueue = createQueue(deps)
  return Object.freeze({
    pending: () => pending,
    ready: () => Boolean(deps.transmit || deps.getSock()?.ws?.isOpen),
    async send(number, text, { control = false } = {}) {
      const allowed = () => mayReceive(number, { control }) === true
      if (!/^\d{8,15}$/.test(number) || !allowed()) return false
      return enqueue(`${number}@s.whatsapp.net`, text, { mayStart: allowed })
    },
  })
}
