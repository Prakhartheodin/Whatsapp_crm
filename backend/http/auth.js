import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { verifyPassword, normalizeUsername } from '../auth/password.js'

const WEEK_MS = 7 * 24 * 3600_000
const WINDOW_MS = 15 * 60_000
const MAX_FAILS = 5
const MAX_TRACKED = 10_000
const BAD_LOGIN = 'Wrong username or password.'
// Well-formed hash that matches nothing: unknown usernames still cost one scrypt.
const DUMMY_HASH = `scrypt$${'0'.repeat(32)}$${'0'.repeat(128)}`

const digest = (s) => createHash('sha256').update(String(s)).digest()
const sameString = (a, b) => timingSafeEqual(digest(a), digest(b))
const hmac = (payload, secret) => createHmac('sha256', secret).update(payload).digest('base64url')

export function createAuth({ Admin, config }) {
  const fails = new Map() // ip -> { count, resetAt }
  const cookieOpts = { httpOnly: true, sameSite: 'strict', secure: config.nodeEnv === 'production', path: '/' }

  function tokenOk(req) {
    const given = req.get('x-api-token') ?? req.query.token
    return Boolean(config.apiToken) && typeof given === 'string' && sameString(given, config.apiToken)
  }

  // In the cookie and compared on every request, so a logout or a new password ends every session, also after a reset
  // from the command line. Costs one read of a one-document collection per request.
  const stamp = (admin) => hmac(`${admin.passwordHash}|${admin.sessionEpoch ?? 0}`, config.sessionSecret).slice(0, 22)

  async function sessionUser(req) {
    const value = /(?:^|;\s*)sid=([^;]+)/.exec(req.get('cookie') || '')?.[1]
    const [payload, sig, extra] = (value || '').split('.')
    if (!payload || !sig || extra !== undefined) return null
    const expected = Buffer.from(hmac(payload, config.sessionSecret))
    const got = Buffer.from(sig)
    if (got.length !== expected.length || !timingSafeEqual(got, expected)) return null
    let session
    try {
      session = JSON.parse(Buffer.from(payload, 'base64url').toString())
    } catch {
      return null
    }
    const { u, exp, s } = session ?? {}
    if (typeof u !== 'string' || typeof s !== 'string' || !(exp > Date.now())) return null
    const admin = await Admin.findById('admin').lean()
    return admin && admin.username === u && sameString(s, stamp(admin)) ? u : null
  }

  async function requireAuth(req, res, next) {
    const user = (await sessionUser(req)) ?? (tokenOk(req) ? 'api-token' : null)
    if (!user) return res.status(401).json({ error: 'Not logged in.' })
    req.user = user
    next()
  }

  /** The admin when name and password are right, null when not. Throws a 429 after 5 wrong tries (login and Setup together). */
  async function verify(req, name, password) {
    const now = Date.now()
    // Entries are inserted in resetAt order, so expired ones sit at the front: stop at the first live one.
    for (const [ip, e] of fails) {
      if (e.resetAt > now) break
      fails.delete(ip)
    }
    // shortcut: past MAX_TRACKED IPs in 15 min the oldest is forgotten (resets its limit); key IPv6 by /64 if abused.
    if (!fails.has(req.ip) && fails.size >= MAX_TRACKED) fails.delete(fails.keys().next().value)
    const entry = fails.get(req.ip) ?? { count: 0, resetAt: now + WINDOW_MS }
    if (entry.count >= MAX_FAILS) {
      const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000)
      throw Object.assign(new Error('Too many wrong passwords. Try again later.'), { status: 429, expose: true, details: { retryAfterSec } })
    }
    // Counted before the check so parallel guesses cannot slip past the limit; a success clears it.
    entry.count++
    fails.set(req.ip, entry)

    const admin = await Admin.findById('admin').lean()
    const known = admin?.username === name
    // Always one scrypt, so a wrong username and a wrong password take the same time.
    const ok = (await verifyPassword(password, known ? admin.passwordHash : DUMMY_HASH)) && known
    if (!ok) return null
    fails.delete(req.ip)
    return admin
  }

  async function login(req, res) {
    const { username, password } = req.body ?? {}
    if (typeof username !== 'string' || typeof password !== 'string' || username.length > 64 || password.length > 200) {
      return res.status(400).json({ error: 'Send username and password as text.' })
    }
    const admin = await verify(req, normalizeUsername(username), password)
    if (!admin) return res.status(401).json({ error: BAD_LOGIN })
    const payload = Buffer.from(JSON.stringify({ u: admin.username, exp: Date.now() + WEEK_MS, s: stamp(admin) })).toString('base64url')
    res.cookie('sid', `${payload}.${hmac(payload, config.sessionSecret)}`, { ...cookieOpts, maxAge: WEEK_MS })
    res.json({ ok: true })
  }

  /** Asks a logged-in admin for the password again. 403, not 401: the session itself is fine. */
  async function confirmPassword(req) {
    const { password } = req.body ?? {}
    const deny = (message, reason) => Object.assign(new Error(message), { status: 403, expose: true, details: { reason } })
    if (typeof password !== 'string' || !password || password.length > 200) throw deny('Enter your password.', 'passwordNeeded')
    if (!(await verify(req, req.user, password))) throw deny('Wrong password.', 'wrongPassword')
  }

  /** Ends every session, on every device. */
  async function logout(req, res) {
    if (req.user !== 'api-token') await Admin.updateOne({ _id: 'admin' }, { $inc: { sessionEpoch: 1 } })
    res.clearCookie('sid', cookieOpts)
    res.json({ ok: true })
  }

  return { requireAuth, login, logout, confirmPassword }
}
