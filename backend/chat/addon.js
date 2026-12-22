const TIMEOUT_MS = 60_000 // the assistant may call several lookups before it answers

/** ask({ phone, messages: [{ role, text }] }) -> answer text. Throws; err.status is the HTTP status, if any. */
export function createAddon({ addonUrl, addonKey }, { fetch }) {
  return async function ask({ phone, messages }) {
    const res = await fetch(addonUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': addonKey },
      body: JSON.stringify({ phone, messages }),
      redirect: 'error', // never carry the key to another address
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok) throw Object.assign(new Error(`Addon answered ${res.status}`), { status: res.status })
    const { answer } = await res.json()
    if (typeof answer !== 'string' || !answer.trim()) throw new Error('Addon sent an empty answer')
    return answer.trim()
  }
}

/** The assistant writes Markdown; WhatsApp has its own marks and shows long texts badly. */
export function toWhatsApp(markdown) {
  const text = markdown
    .replace(/^#{1,6}[ \t]+(.+)$/gm, (_, title) => `*${title.replaceAll('**', '').trim()}*`)
    .replace(/\*\*([^*\n]+)\*\*/g, '*$1*')
  return text.length > 3500 ? `${text.slice(0, 3500)}…\n\n(Shortened. Ask about one item for the full answer.)` : text
}
