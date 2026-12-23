// Pure formatting helpers. No DOM, so they import in Node for tests.
// IST is fixed at UTC+5:30 (no DST), so plain offset arithmetic is exact.
const IST_MS = 330 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const DASH = '—'

export const dash = (v) => (v == null || v === '' ? DASH : String(v))

export const fmtFare = (v) => (v == null || v === '' ? DASH : `₹${v}`)

export const sourceLabel = (s) => (!s ? DASH : s === 'app' ? 'App' : s.replace(/^whatsapp:/, ''))

// "YYYY-MM-DD" of the IST calendar day containing `date`.
export const istToday = (date = new Date()) => new Date(date.getTime() + IST_MS).toISOString().slice(0, 10)

export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)

// UTC instant of 00:00 IST on `day`.
const istMidnight = (day) => Date.parse(`${day}T00:00:00Z`) - IST_MS

// Today shows time only; any other day shows "24 Nov, 06:00".
export function fmtWhen(iso, now = new Date()) {
  const t = iso ? Date.parse(iso) : NaN
  if (Number.isNaN(t)) return DASH
  const d = new Date(t + IST_MS)
  const time = `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
  if (d.toISOString().slice(0, 10) === istToday(now)) return time
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${time}`
}

// A real calendar day "YYYY-MM-DD" (rejects 2026-02-31, which Date would roll over).
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

// The API reads a bare day as the whole IST day, `to` inclusive, so send the days as picked.
export const dayRange = (fromDay, toDay) => ({
  from: isDay(fromDay) ? fromDay : undefined,
  to: isDay(toDay) ? toDay : undefined,
})

export const PRESETS = ['last24', 'today', 'yesterday', '7days']

// Open-ended presets have no `to`, so a re-fetch keeps catching new bookings.
// `to` is inclusive on the API, so "yesterday" ends 1 ms before today's IST midnight.
export function presetRange(name, now = new Date()) {
  const today = istToday(now)
  const iso = (ms) => new Date(ms).toISOString()
  switch (name) {
    case 'last24': return { from: iso(now.getTime() - DAY_MS) }
    case 'today': return { from: iso(istMidnight(today)) }
    case 'yesterday': return { from: iso(istMidnight(addDays(today, -1))), to: iso(istMidnight(today) - 1) }
    case '7days': return { from: iso(now.getTime() - 7 * DAY_MS) }
    default: throw new Error(`Unknown date preset: ${name}`)
  }
}

// True once the IST calendar day differs from the one the rows were rendered on.
export const istDayChanged = (renderedDay, now = new Date()) => istToday(now) !== renderedDay

// A group is quiet only inside the heartbeat window (IST "HH:MM"-"HH:MM") and only when a threshold is set.
export function isGroupQuiet(lastMessageAt, minutes, windowStart, windowEnd, now = new Date()) {
  if (!(minutes > 0) || !/^\d{2}:\d{2}$/.test(windowStart || '') || !/^\d{2}:\d{2}$/.test(windowEnd || '')) return false
  const hhmm = new Date(now.getTime() + IST_MS).toISOString().slice(11, 16)
  if (hhmm < windowStart || hhmm >= windowEnd) return false
  // As in jobs/heartbeat.js: the night does not count, so silence is measured from the window start at the earliest.
  const start = Date.parse(`${istToday(now)}T${windowStart}:00+05:30`)
  const last = (lastMessageAt && Date.parse(lastMessageAt)) || 0
  return now.getTime() - Math.max(last, start) >= minutes * 60000
}

// Status lines for the outputs queue; nothing for zero or missing counts.
export function outputsNote(counts = {}) {
  const n = (v) => (Number.isInteger(v) && v > 0 ? v : 0)
  const lines = []
  if (n(counts.outputsPending)) lines.push(`${counts.outputsPending} alert${counts.outputsPending === 1 ? '' : 's'} waiting to send`)
  if (n(counts.outputsFailed)) lines.push(`${counts.outputsFailed} alert${counts.outputsFailed === 1 ? '' : 's'} failed`)
  if (n(counts.forwardsPending)) lines.push(`${counts.forwardsPending} group message${counts.forwardsPending === 1 ? '' : 's'} waiting to forward`)
  if (n(counts.forwardsDropped)) lines.push(`In the last 24 hours, ${counts.forwardsDropped} forward${counts.forwardsDropped === 1 ? '' : 's'} failed`)
  return lines
}

// Status line for EXCEL_FILE; null when it is off.
export function excelNote(excel, when) {
  if (!excel) return null
  const problem = {
    locked: 'Excel file not updated: it is open in Excel or cannot be written',
    notOurs: 'Excel file not written: another workbook has that name. Change EXCEL_FILE',
    failed: 'Excel file could not be written, see the log',
  }[excel.problem]
  return problem ?? (excel.updatedAt ? `Excel file updated ${when}` : 'Excel file is being written')
}

export const quietLabel =(minutes) => `Quiet ${minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`}+`

// ---------- Setup ----------
/** Digits with country code, as the server stores them (backend/settings.js): a bare Indian mobile number gets 91. */
export function numberDigits(v) {
  const digits = String(v).replace(/[\s()+-]/g, '')
  return !String(v).trim().startsWith('+') && /^0?[6-9]\d{9}$/.test(digits) ? `91${digits.slice(-10)}` : digits
}

/** "919876543210" -> "+91 98765 43210"; what is not a complete number stays as typed. */
export function phoneLabel(v) {
  const d = numberDigits(v)
  if (/^91\d{10}$/.test(d)) return `+91 ${d.slice(2, 7)} ${d.slice(7)}`
  return /^\d{8,15}$/.test(String(v)) ? `+${v}` : String(v)
}

export const minutesLeft = (sec) => {
  const min = Math.max(1, Math.ceil((sec || 60) / 60))
  return `${min} minute${min === 1 ? '' : 's'}`
}

/** What differs between the saved settings and the edited ones: [{ text, value? }], one per change. */
export function setupChanges(saved, draft) {
  const was = saved.targetNumbers
  const now = [...new Set(draft.targetNumbers.filter((n) => n.trim()).map(numberDigits))]
  const groups = new Set(draft.targetGroupIds)
  const sameGroups = groups.size === saved.targetGroupIds.length && saved.targetGroupIds.every((id) => groups.has(id))
  const excel = draft.excelFile.trim()
  return [
    !sameGroups && { text: `Read ${groups.size} group${groups.size === 1 ? '' : 's'}` },
    ...now.filter((n) => !was.includes(n)).map((n) => ({ text: 'Send bookings also to', value: phoneLabel(n) })),
    ...was.filter((n) => !now.includes(n)).map((n) => ({ text: 'Stop sending to', value: phoneLabel(n) })),
    draft.forwardAll !== saved.forwardAll && { text: draft.forwardAll
      ? 'Forward every group message, not only bookings. High risk of WhatsApp restricting the number.'
      : 'Stop forwarding every group message' },
    excel !== saved.excelFile && (excel ? { text: 'Save the Excel file to', value: excel } : { text: 'Stop updating the Excel file' }),
  ].filter(Boolean)
}

/** SVG path of a QR code from rows of '0'/'1'. */
export const qrPath = (rows) => rows.flatMap((row, y) => [...row.matchAll(/1+/g)].map((m) => `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`)).join('')

/** The Show button of a password box. */
export function bindShow(button, input) {
  button.addEventListener('click', () => {
    const show = input.type === 'password'
    input.type = show ? 'text' : 'password'
    button.textContent = show ? 'Hide' : 'Show'
    button.setAttribute('aria-label', show ? 'Hide password' : 'Show password')
  })
}
