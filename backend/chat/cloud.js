// WhatsApp's official Business API (Cloud API) for the chat assistant: Meta calls our webhook with each
// incoming message, and replies go out through Meta's Graph API. No linked device, so no ban for being a bot.
import crypto from 'node:crypto'
import { Readable } from 'node:stream'
import { collect } from './media.js'

const GRAPH = 'https://graph.facebook.com/v27.0' // the version in Meta's docs, Dec 2026; Meta retires versions after about two years
const MAX_BODY = 1_000_000
const MEDIA = { audio: 'audioMessage', image: 'imageMessage', video: 'videoMessage', document: 'documentMessage', sticker: 'stickerMessage' }

// Meta's error codes -> what the person who wrote the message is told.
const REFUSED = {
  131047: 'WhatsApp only lets me message people who wrote to this number in the last 24 hours. Ask them to message it first.',
  131030: 'their number is not on the test list of the Meta app yet. An admin can add it.',
  131026: 'WhatsApp cannot deliver to that number. Check that it is right and uses WhatsApp.',
  190: 'my WhatsApp access has expired. Tell an admin.',
}
const reason = (code) => REFUSED[code] ?? 'WhatsApp refused it.'

/** Checks the WA_CLOUD_* settings once at start. Throws with the variable's name. */
export function cloudSettings(env) {
  const need = (name, ok, hint) => {
    const value = (env[name] ?? '').trim()
    if (!ok(value)) throw new Error(`${name}: ${hint}`)
    return value
  }
  const port = Number(env.WA_CLOUD_PORT || 3100)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('WA_CLOUD_PORT: must be a port number')
  return {
    token: need('WA_CLOUD_TOKEN', (v) => v.length >= 20, 'the access token of the Meta system user'),
    phoneNumberId: need('WA_CLOUD_PHONE_NUMBER_ID', (v) => /^\d{5,25}$/.test(v), 'the "Phone number ID" shown in the Meta app (digits; it is not the phone number)'),
    appSecret: need('WA_CLOUD_APP_SECRET', (v) => v.length >= 16, 'the "App secret" of the Meta app'),
    verifyToken: need('WA_CLOUD_VERIFY_TOKEN', (v) => v.length >= 16, 'any random text of 16+ characters; type the same text into Meta\'s webhook form'),
    port,
  }
}

const digest = (value) => crypto.createHash('sha256').update(String(value)).digest()
const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b))

/** One message of Meta's webhook in the shape chat/bot.js reads, or null for what it does not handle. */
function incoming(m) {
  // No phone number (WhatsApp usernames): the assistant knows people by number only, so it stays silent.
  if (!/^\d{8,15}$/.test(m?.from ?? '') || !m.id) return null
  const message = m.type === 'text' ? { conversation: String(m.text?.body ?? '') } : MEDIA[m.type] && { [MEDIA[m.type]]: { mediaId: m[m.type]?.id, mimetype: m[m.type]?.mime_type, caption: m[m.type]?.caption } }
  return message ? { key: { id: m.id, remoteJid: `${m.from}@s.whatsapp.net`, fromMe: false }, message, messageTimestamp: Number(m.timestamp) } : null
}

export function createCloud({ token, phoneNumberId, appSecret, verifyToken }, { fetch, logger }) {
  /** The `transmit` of whatsapp/send.js: true when Meta took the message, else { refused: why }. Throws when unsure. */
  async function transmit(to, text) {
    const res = await fetch(`${GRAPH}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      // preview_url false: Meta never fetches a link that someone wrote.
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: text } }),
      redirect: 'error', // never carry the token to another address
      signal: AbortSignal.timeout(15_000),
    })
    if (res.ok) return true
    if (res.status >= 500) throw new Error(`Meta answered ${res.status}`) // may have gone out
    const code = (await res.json().catch(() => null))?.error?.code
    logger.error({ status: res.status, code }, `WhatsApp refused a message: ${reason(code)}`) // never the token or the text
    return { refused: reason(code) }
  }

  /** The bytes of a received voice note, photo or PDF. Meta gives a short-lived address, which also needs the token. */
  async function download(m, max) {
    const { mediaId } = Object.values(m.message)[0]
    if (!/^\d{5,30}$/.test(mediaId ?? '')) throw new Error('Meta gave no media id')
    const get = async (url) => {
      const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(60_000) })
      if (!res.ok) throw Object.assign(new Error(`Meta answered ${res.status} for a media file`), { status: res.status })
      return res
    }
    const { url, file_size: size } = await (await get(`${GRAPH}/${mediaId}`)).json()
    if (Number(size) > max) throw Object.assign(new Error('media too big'), { problem: 'tooBig' })
    // The token goes with this request too: only ever to Meta.
    const { protocol, hostname } = new URL(url)
    if (protocol !== 'https:' || !/(^|\.)(fbsbx\.com|facebook\.com|fbcdn\.net|whatsapp\.net)$/.test(hostname)) throw new Error('Meta gave an unexpected media address')
    return collect(Readable.fromWeb((await get(url)).body), max)
  }

  /**
   * The webhook, as a node:http handler. onMessages({ messages }) gets incoming messages;
   * onFailed(number, why) is called when Meta reports later that a message was not delivered.
   */
  const handler = ({ onMessages, onFailed }) => async (req, res) => {
    const end = (status, text = '') => res.writeHead(status, { 'content-type': 'text/plain' }).end(text)
    try {
      const url = new URL(req.url, 'http://localhost')
      if (url.pathname !== '/webhook') return end(404)
      if (req.method === 'GET') { // Meta's one-time check when the webhook address is saved
        const ok = url.searchParams.get('hub.mode') === 'subscribe' && same(url.searchParams.get('hub.verify_token') ?? '', verifyToken)
        return ok ? end(200, url.searchParams.get('hub.challenge') ?? '') : end(403)
      }
      if (req.method !== 'POST') return end(405)
      const chunks = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > MAX_BODY) return end(413)
        chunks.push(chunk)
      }
      const raw = Buffer.concat(chunks)
      // Signed by Meta with the app secret: anyone can find the address, only Meta can sign.
      const signature = `sha256=${crypto.createHmac('sha256', appSecret).update(raw).digest('hex')}`
      if (!same(req.headers['x-hub-signature-256'] ?? '', signature)) return end(401)
      end(200) // before the work: Meta sends again when the answer is slow, and the bot drops repeats by id
      for (const entry of JSON.parse(raw).entry ?? []) {
        for (const { field, value } of entry.changes ?? []) {
          if (field !== 'messages' || value?.metadata?.phone_number_id !== phoneNumberId) continue
          const messages = (value.messages ?? []).map(incoming).filter(Boolean)
          if ((value.messages ?? []).some((m) => !m?.from && m?.from_user_id)) {
            logger.warn('message ignored: WhatsApp gave no phone number for the sender (they use a username)')
          }
          if (messages.length) onMessages({ messages })
          for (const s of value.statuses ?? []) {
            if (s.status === 'failed') onFailed(String(s.recipient_id ?? ''), reason(s.errors?.[0]?.code))
          }
        }
      }
    } catch (err) {
      logger.error({ err }, 'could not handle a webhook call')
      if (!res.headersSent) end(400)
    }
  }

  return { transmit, download, handler }
}
