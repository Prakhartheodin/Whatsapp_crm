import fs from 'node:fs/promises'
import { isBookingsFile, writeBookings } from '../outputs/excel.js'

const TICK_MS = 60_000

/**
 * EXCEL_FILE: keeps an .xlsx of all confirmed bookings up to date. Every minute, when the bookings changed (or
 * the file is gone), the whole file is rebuilt next to it and renamed over it, so there are no missed or double
 * rows and never a half-written file. Edits made by hand in the file are lost at the next rebuild.
 * A workbook this service did not write is never replaced. While Excel has the file open, Windows refuses the
 * rename; it is tried again every minute.
 * Ceiling: each check reads every confirmed booking in MongoDB, fine for tens of thousands; past that, index decidedAt
 * and split the file by year.
 */
export function createExcelFile({ Booking, file, logger, now = () => new Date() }) {
  const tmp = `${file}.tmp`
  const state = { updatedAt: null, count: null, problem: null } // problem: null | 'locked' | 'notOurs' | 'failed'
  let written = null // fingerprint of the bookings in the file
  let ours = false
  let timer
  let running = null

  // Changes when a booking is confirmed, undone or gets another source.
  async function fingerprint() {
    const [r] = await Booking.aggregate([
      { $match: { status: 'confirmed' } },
      { $group: { _id: null, n: { $sum: 1 }, last: { $max: '$decidedAt' }, sources: { $sum: { $size: { $ifNull: ['$otherSources', []] } } } } },
    ])
    return { count: r?.n ?? 0, print: r ? `${r.n}|${+r.last}|${r.sources}` : 'none' }
  }

  function problem(kind, err) {
    if (state.problem !== kind) logger.error({ code: err?.code, err: err?.code ? undefined : err }, {
      notOurs: 'EXCEL_FILE already exists and is not a bookings file of this service; it is left alone. Choose another file name.',
      locked: 'EXCEL_FILE cannot be replaced (open in Excel, or no write access); trying again every minute',
      failed: 'could not write EXCEL_FILE; trying again every minute',
    }[kind])
    state.problem = kind
  }

  async function build() {
    const handle = await fs.open(tmp, 'w', 0o600)
    const out = handle.createWriteStream()
    // A full disk is an 'error' event on the stream, which exceljs would never report.
    const failed = new Promise((_, reject) => out.once('error', reject))
    const closed = new Promise((resolve) => out.once('close', resolve))
    try {
      await Promise.race([failed, writeBookings(out, Booking.find({ status: 'confirmed' }).sort({ receivedAt: 1 }).lean().cursor())])
    } catch (err) {
      out.destroy()
      throw err
    } finally {
      await closed // Windows neither renames nor deletes a file that is still open
    }
  }

  async function runOnce() {
    const exists = await fs.access(file).then(() => true, () => false)
    const { count, print } = await fingerprint() // before the build: a change during it is picked up next time
    if (exists && ours && print === written) return
    if (exists && !ours && !(await isBookingsFile(file))) return problem('notOurs')
    try {
      await build()
      await fs.rename(tmp, file)
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => {})
      throw err
    }
    ours = true
    written = print
    if (state.problem) logger.info('EXCEL_FILE is up to date again')
    Object.assign(state, { updatedAt: now(), count, problem: null })
  }
  const run = () => (running ??= runOnce()
    .catch((err) => problem(['EBUSY', 'EPERM', 'EACCES'].includes(err.code) ? 'locked' : 'failed', err))
    .finally(() => { running = null }))

  return {
    file,
    run,
    state: () => ({ ...state }),
    start() {
      run()
      clearInterval(timer)
      timer = setInterval(run, TICK_MS)
      timer.unref()
    },
    /** Resolves when a rebuild under way has finished. */
    async stop() {
      clearInterval(timer)
      await running
    },
  }
}
