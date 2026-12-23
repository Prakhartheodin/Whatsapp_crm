import fs from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import makeWASocket, { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } from 'baileys'
import qrcode from 'qrcode-terminal'
import { config } from '../config.js'
import { logger } from '../logger.js'

// READ-ONLY SESSION. This project must never call: readMessages, sendPresenceUpdate,
// presenceSubscribe, groupAcceptInvite, or any send function outside whatsapp/send.js.

// status: connecting | open | reconnecting | logged_out | replaced | blocked | needs_link
export const waState = { status: 'connecting', since: new Date() }
const setStatus = (status) => Object.assign(waState, { status, since: new Date() })

// Codes where retrying is useless or harmful: stop and wait for a human.
const STOP = {
  [DisconnectReason.loggedOut]: 'logged_out',
  [DisconnectReason.connectionReplaced]: 'replaced',
  [DisconnectReason.forbidden]: 'blocked',
  [DisconnectReason.multideviceMismatch]: 'logged_out',
}

const see = (status) => `See README.md, "What each stop status means" > ${status}.`
// `link`: the command that links this session (`npm run groups`; the chat assistant links with `npm run chat`).
const stopHelp = (link) => ({
  logged_out: `WhatsApp unlinked this device. Not reconnecting. Stop the service, move the auth folder (${config.authDir}) aside, run \`${link}\` in a terminal to link again, then start the service. ${see('logged_out')}`,
  replaced: `Another process or device opened this same session (a second copy of the service, or \`${link}\` while the service runs). Not reconnecting. Stop the other one, then restart this service. No re-link needed. ${see('replaced')}`,
  blocked: `WhatsApp refused this account (403). Not reconnecting. Do NOT re-link: the account is restricted. Check WhatsApp on the phone. ${see('blocked')}`,
  needs_link: `No linked WhatsApp session, and no terminal to show a QR or pairing code in. Stop this service, run \`${link}\` in a terminal to link, then start it again. ${see('needs_link')}`,
})

/** Pure decision after a close: { stop: status } or { delay: ms, attempt: next attempt count }. */
export function nextStep(code, attempt, rand = Math.random()) {
  if (STOP[code]) return { stop: STOP[code] }
  // 515 is the normal "restart" right after linking: reconnect at once.
  if (code === DisconnectReason.restartRequired) return { delay: 0, attempt }
  return { delay: Math.min(2000 * 2 ** attempt, 5 * 60_000) * (0.5 + rand / 2), attempt: attempt + 1 }
}

// Linking from the dashboard (handlers.webLink). null, or { phase, phone?, qr?, code? }:
// getting -> qr | code -> linking -> null (connected); or it ends in expired | failed.
// Whoever sees the QR or pairing code can link the account, so they must never be logged or put in /health.
let link = null
export const getLink = () => link
export const isLinking = () => ['getting', 'qr', 'code'].includes(link?.phase)

let attempt = 0
let stableTimer
let currentSock

/** The newest socket (for whatsapp/send.js, which checks that it is open). */
export const getSock = () => currentSock

let closing = false
/** Shutdown: closes the socket without reconnecting. Not a logout: the device stays linked. */
export function closeWhatsApp() {
  closing = true
  currentSock?.end(undefined)
}

// Credential writes in flight; flushCreds() lets callers wait for them before process.exit.
const pending = new Set()
function track(p) {
  pending.add(p)
  p.finally(() => pending.delete(p))
}
export async function flushCreds() {
  while (pending.size) await Promise.all(pending)
}

const credsFile = () => path.join(config.authDir, 'creds.json')
const backupFile = () => path.join(config.authDir, 'creds.backup.json')

async function jsonState(file) {
  try {
    JSON.parse(await fs.readFile(file, 'utf8'))
    return 'ok'
  } catch (err) {
    return err.code === 'ENOENT' ? 'missing' : 'bad'
  }
}

/** `account` is written when the phone accepts the link; without it, creds.json is a leftover of an unused pairing code. */
const isLinked = () => fs.readFile(credsFile(), 'utf8').then((s) => Boolean(JSON.parse(s).account), () => false)

// WhatsApp refuses (405) clients whose WhatsApp Web version is too old, and the one built into the installed Baileys
// ages. So the current one is read from Baileys' GitHub, once per start and again after a 405. No answer in 5 s:
// the built-in one is used.
let version
async function webVersion() {
  if (!version) {
    const latest = await Promise.race([fetchLatestBaileysVersion(), delay(5000, null, { ref: false })])
    if (latest?.isLatest) version = latest.version
    else logger.warn('could not read the current WhatsApp Web version from GitHub; using the one built into Baileys')
  }
  return version ? { version } : {}
}

/** False when creds.json is damaged and no valid backup exists (never silently start a new identity). */
export async function prepareAuthDir() {
  await fs.mkdir(config.authDir, { recursive: true, mode: 0o700 })
  await fs.chmod(config.authDir, 0o700).catch(() => {}) // no-op on Windows
  if ((await jsonState(credsFile())) !== 'bad') return true
  if ((await jsonState(backupFile())) === 'ok') {
    await fs.copyFile(backupFile(), credsFile())
    logger.warn('creds.json was damaged; restored it from creds.backup.json')
    return true
  }
  return false
}

export async function backupCreds() {
  const text = await fs.readFile(credsFile(), 'utf8')
  JSON.parse(text) // never back up a damaged file
  await fs.writeFile(backupFile(), text, { mode: 0o600 })
}

function stop(status, handlers, details = {}, message = handlers.webLink && ['needs_link', 'logged_out'].includes(status)
  ? 'WhatsApp is not connected. Open the dashboard, go to Setup and press Connect.'
  : stopHelp(handlers.linkCommand ?? 'npm run groups')[status]) {
  link = null
  setStatus(status)
  logger.fatal({ ...details, status }, message)
  handlers.onStop?.(status)
}

/** Linking ended without a link: cancelled (no phase), 'expired' or 'failed'. The next press of Connect starts again. */
function endLink(phase) {
  link = phase ? { phase } : null
  setStatus('needs_link')
  logger.info({ phase }, 'whatsapp linking ended without a link')
}

/**
 * @param {{ onSocket?: (sock) => void, onOpen?: (sock) => void, onStop?: (status: string) => void, linkCommand?: string, webLink?: boolean }} handlers
 * webLink: the QR code is only shown on the dashboard, after linkWhatsApp().
 * onSocket runs for every new socket (attach event listeners there). onStop runs once per stop status
 * (index.js runs the heartbeat check there, which sends the Telegram alert).
 */
export async function startWhatsApp(handlers = {}) {
  if (closing) return // shutting down: no new socket
  if (!(await prepareAuthDir())) {
    stop('logged_out', handlers, {}, `creds.json in ${config.authDir} is damaged and there is no valid creds.backup.json. Not starting WhatsApp, so no new identity is created. Move the auth folder aside and link again. ${see('logged_out')}`)
    return
  }
  // Never linked: wait for the Connect button instead of asking WhatsApp for codes nobody sees.
  if (handlers.webLink && !link && !(await isLinked())) return stop('needs_link', handlers)
  const { state, saveCreds } = await useMultiFileAuthState(config.authDir)
  const sock = (handlers.makeSocket ?? makeWASocket)({ // makeSocket: tests only
    ...(!handlers.makeSocket && (await webVersion())),
    auth: state,
    logger: logger.child({ mod: 'baileys' }, { level: 'warn' }),
    markOnlineOnConnect: false, // no presence; also keeps delivery acks "inactive"
    // Only the small default sync. Do not disable it with shouldSyncHistoryMessage:
    // Baileys needs it for sender-ID mappings and warns of session errors without it.
    syncFullHistory: false,
  })
  currentSock = sock
  let pairingRequested = false
  let stopped = false

  sock.ev.on('creds.update', () => {
    track(saveCreds().catch((err) => logger.error({ err }, 'could not save WhatsApp credentials')))
  })
  handlers.onSocket?.(sock)

  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (sock !== currentSock) return // cancelled, or replaced by a newer socket
    // `qr` is only emitted when the auth folder holds no valid session, so a linked
    // number is never asked to re-link.
    if (qr && handlers.webLink && isLinking()) {
      if (!link.phone) {
        link = { phase: 'qr', qr }
      } else if (!pairingRequested) {
        pairingRequested = true
        const { phone } = link
        try {
          const code = await sock.requestPairingCode(phone)
          if (sock === currentSock && isLinking()) link = { phase: 'code', phone, code }
        } catch (err) {
          logger.error({ err }, 'could not get a pairing code')
          if (sock !== currentSock || !isLinking()) return
          dropSocket()
          endLink('failed')
          return
        }
      }
    } else if (qr) {
      // Under pm2 nobody sees the terminal, and a QR/pairing code in a log file lets anyone link.
      if (handlers.webLink || !process.stdout.isTTY) {
        stopped = true
        sock.end(undefined)
        stop('needs_link', handlers)
        return
      }
      if (!config.pairingPhoneNumber) {
        console.log('\nScan with WhatsApp > Linked devices > Link a device:\n')
        qrcode.generate(qr, { small: true })
      } else if (!pairingRequested) {
        pairingRequested = true
        try {
          const code = await sock.requestPairingCode(config.pairingPhoneNumber)
          console.log(`\nPairing code: ${code}\nWhatsApp > Linked devices > Link a device > Link with phone number instead\n`)
        } catch (err) {
          logger.error({ err }, 'could not get a pairing code')
        }
      }
    }

    if (connection === 'open') {
      link = null
      // Reset backoff only after a stable minute, so a connection that drops right after opening still backs off.
      stableTimer = setTimeout(() => { attempt = 0 }, 60_000)
      stableTimer.unref()
      setStatus('open')
      logger.info('whatsapp connected')
      const inFlight = [...pending]
      track(Promise.all(inFlight).then(backupCreds).catch((err) => logger.warn({ err }, 'could not back up creds.json')))
      handlers.onOpen?.(sock)
    }

    if (connection === 'close') {
      clearTimeout(stableTimer)
      if (stopped || closing) return
      const code = lastDisconnect?.error?.output?.statusCode
      if (code === 405) version = undefined
      if (link?.phase === 'linking') link = null // a drop after that is an ordinary reconnect
      if (isLinking()) {
        if (code === DisconnectReason.restartRequired) link = { phase: 'linking' } // the code was used
        // Not used within a few minutes, or no answer: wait for the next press instead of asking for codes forever.
        else if (code !== DisconnectReason.forbidden) return endLink(code === DisconnectReason.timedOut && link.phase !== 'getting' ? 'expired' : 'failed')
      }
      const step = nextStep(code, attempt)
      if (step.stop) return stop(step.stop, handlers, { code })
      attempt = step.attempt
      setStatus('reconnecting')
      logger.warn({ code, delayMs: Math.round(step.delay) }, 'whatsapp disconnected; reconnecting')
      setTimeout(() => reconnect(handlers), step.delay)
    }
  })

  return sock
}

/** Ends the current socket so that its last events are ignored. */
function dropSocket() {
  const sock = currentSock
  currentSock = undefined
  sock?.end(undefined)
}

let starting = false
/**
 * The dashboard's Connect button. phone: link with a pairing code for that number instead of a QR code. True when a
 * connection was started; false when there is nothing to connect (already connected or connecting).
 * A session WhatsApp still knows (taken over, restricted) is only reconnected. A dead one is moved aside, not deleted.
 */
export async function linkWhatsApp(handlers, phone) {
  const before = waState.status
  if (closing || starting || !(isLinking() || ['needs_link', 'logged_out', 'replaced', 'blocked'].includes(before))) return false
  starting = true
  if (isLinking()) dropSocket() // switching between QR and pairing code
  setStatus('connecting')
  link = { phase: 'getting', phone }
  attempt = 0
  try {
    await flushCreds()
    if (before === 'logged_out') {
      await fs.rename(config.authDir, `${config.authDir}.old-${Date.now()}`).catch((err) => { if (err.code !== 'ENOENT') throw err })
    }
    if (await isLinked()) link = null
    else await fs.rm(credsFile(), { force: true })
    await startWhatsApp(handlers)
  } catch (err) {
    link = null
    setStatus(before === 'connecting' ? 'needs_link' : before)
    throw err
  } finally {
    starting = false
  }
  return true
}

/** The Cancel button. False when no code is waiting to be used. */
export function cancelLink() {
  if (starting || !isLinking()) return false
  dropSocket()
  endLink()
  return true
}

const GROUPS_MS = 10_000
let groupsCache = null
/** Groups the linked number is in, [{ id, name }], or null when not connected. Asks WhatsApp at most every 10 seconds. */
export async function listGroups() {
  const sock = currentSock
  if (waState.status !== 'open') return null
  if (groupsCache?.sock !== sock || Date.now() - groupsCache.at > GROUPS_MS) {
    // It also returns member lists; they are dropped on purpose.
    const groups = Object.values(await sock.groupFetchAllParticipating()).map((g) => ({ id: g.id, name: g.subject || g.id }))
    groupsCache = { sock, at: Date.now(), groups: groups.sort((a, b) => a.name.localeCompare(b.name)) }
  }
  return groupsCache.groups
}

function reconnect(handlers) {
  if (closing) return
  startWhatsApp(handlers).catch((err) => {
    logger.error({ err }, 'whatsapp reconnect failed')
    const step = nextStep(undefined, attempt)
    attempt = step.attempt
    setTimeout(() => reconnect(handlers), step.delay)
  })
}
