import { Router } from 'express'
import QRCode from 'qrcode-terminal/vendor/QRCode/index.js'
import QRErrorCorrectLevel from 'qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel.js'
import { toNumber } from '../settings.js'

/** Rows of '0'/'1', drawn as SVG by the dashboard. */
export function qrRows(text) {
  const qr = new QRCode(-1, QRErrorCorrectLevel.L)
  qr.addData(text)
  qr.make()
  return qr.modules.map((row) => row.map((on) => (on ? '1' : '0')).join(''))
}

/**
 * The Setup screen. Logged-in admin only, not the API token: whoever sees the QR code can link the account, and
 * the settings decide where messages go. confirmPassword(req) throws unless the body has the admin's password.
 * setup: { settings, whatsapp() -> { status, since, number }, getLink(), isLinking(), link(phone?) -> boolean,
 *   cancel() -> boolean, groups() -> [{ id, name }] | null, groupName(id), sent(), excel(), excelExample, changed(what) }
 */
export function createSetupRoutes(setup, confirmPassword) {
  const r = Router()
  r.use(['/api/setup', '/api/whatsapp'], (req, res, next) => {
    if (req.user === 'api-token') return res.status(403).json({ error: 'Log in as the admin to use this.' })
    res.set('Cache-Control', 'no-store')
    next()
  })
  const view = () => {
    const link = setup.getLink()
    const settings = setup.settings.get()
    return {
      settings,
      updatedAt: setup.settings.updatedAt(),
      groups: settings.targetGroupIds.map((id) => ({ id, name: setup.groupName(id) ?? id })),
      whatsapp: setup.whatsapp(),
      link: link && { phase: link.phase, phone: link.phone, code: link.code, qr: link.qr && qrRows(link.qr) },
      sent: setup.sent(),
      excel: setup.excel(),
      excelExample: setup.excelExample,
    }
  }
  r.get('/api/setup', (req, res) => res.json(view()))
  r.post('/api/setup', async (req, res) => {
    const changed = await setup.settings.save(req.body, () => confirmPassword(req))
    if (changed.length) setup.changed(changed.join(', '))
    res.json(view())
  })
  r.post('/api/whatsapp/link', async (req, res) => {
    const phone = req.body?.phone ? toNumber(req.body.phone) : undefined
    // Switching between QR and pairing code: the password was given when this link was started.
    const switching = setup.isLinking()
    if (!switching) await confirmPassword(req)
    if (!(await setup.link(phone))) return res.status(409).json({ error: 'WhatsApp is already connected or connecting.' })
    if (!switching) setup.changed('linking WhatsApp')
    res.json(view())
  })
  r.post('/api/whatsapp/cancel', (req, res) => {
    if (!setup.cancel()) return res.status(409).json({ error: 'There is nothing to cancel.' })
    res.json(view())
  })
  r.get('/api/whatsapp/groups', async (req, res) => {
    const groups = await setup.groups()
    if (!groups) return res.status(409).json({ error: 'Connect WhatsApp first.' })
    res.json({ groups })
  })
  return r
}
