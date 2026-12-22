// Checks the CHAT_* and ADDON_* settings once at start. Throws with the variable's name.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

function phone(name, value) {
  const digits = value.replace(/[\s+-]/g, '')
  // 9876543210 would be read as country code 98 and reach a stranger. A real 10-digit international number needs its +.
  if (digits.startsWith('0') || (digits.length === 10 && !value.trim().startsWith('+'))) {
    throw new Error(`${name}: a number is missing its country code, write e.g. 919876543210`)
  }
  if (!/^\d{8,15}$/.test(digits)) throw new Error(`${name}: every number must be digits with the country code, e.g. 919876543210`)
  return digits
}

export function chatSettings(config) {
  const allowed = new Set(config.chatAllowedNumbers.map((n) => phone('CHAT_ALLOWED_NUMBERS', n)))
  if (!allowed.size) throw new Error('CHAT_ALLOWED_NUMBERS: add at least one number that may use the assistant')

  const admins = new Set(config.chatAdminNumbers.map((n) => phone('CHAT_ADMIN_NUMBERS', n)))
  if (!admins.size) throw new Error('CHAT_ADMIN_NUMBERS: add at least one number (only admins can resume and block)')
  if ([...admins].some((n) => !allowed.has(n))) throw new Error('CHAT_ADMIN_NUMBERS: every admin must also be in CHAT_ALLOWED_NUMBERS')

  const contacts = new Map() // lower-case name -> { name, number }
  for (const entry of config.chatContacts) {
    const at = entry.lastIndexOf(':')
    const name = entry.slice(0, Math.max(at, 0)).trim()
    if (!name || name.includes(':')) throw new Error('CHAT_CONTACTS: use Name:number, separated by commas')
    if (contacts.has(name.toLowerCase())) throw new Error('CHAT_CONTACTS: two contacts have the same name')
    contacts.set(name.toLowerCase(), { name, number: phone('CHAT_CONTACTS', entry.slice(at + 1)) })
  }

  let url
  try {
    url = new URL(config.addonApiUrl)
  } catch {
    throw new Error('ADDON_API_URL: must be the Addon backend address, e.g. http://localhost:8000')
  }
  if (/\/v1\/*$/.test(url.pathname)) throw new Error('ADDON_API_URL: leave out /v1, e.g. http://localhost:8000')
  // The key and the questions travel in this request.
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) {
    throw new Error('ADDON_API_URL: must use https unless the Addon backend runs on this machine')
  }
  if (config.addonApiKey.length < 32) throw new Error('ADDON_API_KEY: must be at least 32 characters, the same value as WHATSAPP_BOT_API_KEY in the Addon backend')
  if (config.chatAuthDir === config.authDir) throw new Error('CHAT_AUTH_DIR: must differ from AUTH_DIR (the assistant needs its own WhatsApp number)')

  return { allowed, admins, contacts, addonUrl: `${url.origin}${url.pathname.replace(/\/+$/, '')}/v1/ai/whatsapp`, addonKey: config.addonApiKey }
}
