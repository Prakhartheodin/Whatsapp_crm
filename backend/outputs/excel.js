import ExcelJS from 'exceljs'
import { ist } from './common.js'

const SHEET = 'Bookings'
const HEADER = ['Received (IST)', 'Trip time (IST)', 'Pickup', 'Drop', 'Car', 'Fare', 'Contact', 'Source',
  'Other sources', 'Confidence', 'Original message']

/** Streams bookings (an async iterable) into `stream` as an .xlsx. isGone: checked per row, true stops early. */
export async function writeBookings(stream, bookings, isGone = () => false) {
  // Row by row; strings are written as strings, so "=..." is never a formula.
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream, useStyles: false, useSharedStrings: false })
  const ws = wb.addWorksheet(SHEET)
  ws.addRow(HEADER).commit()
  for await (const d of bookings) {
    if (isGone()) return // leaving the loop closes the cursor
    ws.addRow([ist(d.receivedAt), ist(d.tripDateTime), d.pickup ?? '', d.drop ?? '', d.carType ?? '', d.fare ?? '',
      d.contact ?? '', d.source ?? '', (d.otherSources ?? []).map((s) => s.source).join(', '), d.confidence ?? '',
      d.rawText ?? '']).commit()
  }
  ws.commit()
  await wb.commit()
}

/** True when the file is a workbook written by writeBookings (so it may be replaced). */
export async function isBookingsFile(file) {
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.readFile(file)
  } catch (err) {
    if (err.code) throw err // cannot be read right now (locked, no access)
    return false // not a workbook
  }
  const ws = wb.worksheets[0]
  return wb.worksheets.length === 1 && ws.name === SHEET && HEADER.every((h, i) => ws.getRow(1).getCell(i + 1).value === h)
}
