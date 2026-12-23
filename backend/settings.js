import fs from 'node:fs/promises'
import path from 'node:path'
import { parseNumbers } from './whatsapp/send.js'
import { isBookingsFile } from './outputs/excel.js'

/** details: { field, index? }, so the Setup screen can mark the input. */
const bad = (msg, details) => Object.assign(new Error(msg), { status: 400, expose: true, details })

/** "+91 98765-43210", "9876543210" or "09876543210" -> "919876543210". A bare Indian mobile number gets its +91. */
export function toNumber(v, index) {
  const fail = (msg) => { throw bad(msg, { field: 'number', index }) }
  if (typeof v !== 'string' || v.length > 40) fail('Invalid WhatsApp number.')
  const digits = v.replace(/[\s()+-]/g, '')
  if (!v.trim().startsWith('+') && /^0?[6-9]\d{9}$/.test(digits)) return `91${digits.slice(-10)}`
  if (!/^\d+$/.test(digits)) fail('This is not a phone number. Write it like +91 98765 43210.')
  if (digits.startsWith('0')) fail('This number has no country code. Write it like +91 98765 43210.')
  const [min, max] = digits.startsWith('91') ? [12, 12] : [8, 15]
  if (digits.length < min) fail('This number is too short. Check it and type it again.')
  if (digits.length > max) fail('This number is too long. Check it and type it again.')
  return digits
}

async function excelPath(v, current) {
  const fail = (msg) => { throw bad(msg, { field: 'excel' }) }
  if (typeof v !== 'string' || v.length > 400) fail('Invalid Excel file.')
  const file = v.trim().replace(/^"(.*)"$/, '$1') // Windows "Copy as path" adds quotes
  if (!file || file === current) return file
  if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file)) fail('Write the full path, starting with the drive, like C:\\Users\\Office\\Documents\\bookings.xlsx.')
  if (!/\.xlsx$/i.test(file)) fail('The file name must end with .xlsx.')
  const folder = await fs.stat(path.dirname(file)).catch(() => null)
  if (!folder?.isDirectory()) fail('That folder does not exist on the office computer.')
  const exists = await fs.access(file).then(() => true, () => false)
  // Unreadable right now (open elsewhere): accepted, the Excel job checks again before it writes.
  if (exists && !(await isBookingsFile(file).catch(() => true))) fail('That file already exists and is not a bookings file. Choose another name.')
  return file
}

/** Checks what the Setup screen sends. Throws a 400 with a message for the person. */
export async function checkSettings(body, current) {
  const { targetGroupIds: groups, targetNumbers: numbers, forwardAll, excelFile } = body ?? {}
  if (!Array.isArray(groups) || groups.length > 50 || !groups.every((g) => typeof g === 'string' && /^[\d-]{5,60}@g\.us$/.test(g))) throw bad('Invalid groups.')
  if (!Array.isArray(numbers) || numbers.length > 50) throw bad('Invalid WhatsApp numbers.')
  if (typeof forwardAll !== 'boolean') throw bad('Invalid forwardAll.')
  const targetNumbers = [...new Set(numbers.map(toNumber))]
  try {
    parseNumbers(targetNumbers.join())
  } catch (err) {
    if (targetNumbers.length) throw bad(err.message.replace('TARGET_NUMBER: a', 'A'), { field: 'number' })
  }
  if (forwardAll && !targetNumbers.length) throw bad('Add at least one WhatsApp number first.', { field: 'forward' })
  return { targetGroupIds: [...new Set(groups)], targetNumbers, forwardAll, excelFile: await excelPath(excelFile, current.excelFile) }
}

/** What a change touches that needs the password: where bookings and messages go. Ticking groups does not. */
const sensitive = (a, b) => [
  String(a.targetNumbers) !== String(b.targetNumbers) && 'WhatsApp numbers',
  a.forwardAll !== b.forwardAll && 'forwarding every message',
  a.excelFile !== b.excelFile && 'Excel file',
  b.forwardAll && b.targetGroupIds.some((id) => !a.targetGroupIds.includes(id)) && 'groups to forward',
].filter(Boolean)

/**
 * The settings of the dashboard's Setup screen. The .env values are used until the first save; from then on the
 * stored ones win. apply(settings) puts them to work without a restart. Saves run one at a time; the last wins.
 */
export function createSettings({ Settings, initial, apply }) {
  let current = initial
  let updatedAt = null
  let queue = Promise.resolve()
  return {
    get: () => current,
    /** Time of the last save, null while the .env values are in use. */
    updatedAt: () => updatedAt,
    async load() {
      const doc = await Settings.findById('collector').lean()
      updatedAt = doc?.updatedAt ?? null
      if (doc) current = Object.fromEntries(Object.keys(initial).map((k) => [k, doc[k] ?? initial[k]]))
      await apply(current)
      return Boolean(doc)
    },
    /** confirm(): awaited before a sensitive change is stored; throws to refuse it. Resolves to what was sensitive. */
    save(body, confirm) {
      const p = queue.then(async () => {
        const next = await checkSettings(body, current)
        const changed = sensitive(current, next)
        if (changed.length) await confirm()
        await Settings.updateOne({ _id: 'collector' }, { $set: next }, { upsert: true })
        current = next
        updatedAt = new Date()
        await apply(next)
        return changed
      })
      queue = p.catch(() => {})
      return p
    },
  }
}
