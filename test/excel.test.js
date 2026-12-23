import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { createExcelFile } from '../backend/jobs/excel.js'
import { fakeModel } from './fake-model.js'

const T0 = new Date('2026-12-23T06:00:00Z')
const booking = (n) => ({ _id: `b${n}`, status: 'confirmed', receivedAt: new Date(+T0 + n), decidedAt: new Date(+T0 + n),
  pickup: `P${n}`, drop: 'Agra', rawText: '=1+1', otherSources: [] })

async function rig(t, docs) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'excel-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const s = { dir, file: path.join(dir, 'bookings.xlsx'), builds: 0, errors: [], Booking: fakeModel(docs) }
  // What the pipeline in jobs/excel.js computes.
  s.Booking.aggregate = async () => {
    const c = docs.filter((d) => d.status === 'confirmed')
    return c.length ? [{ n: c.length, last: Math.max(...c.map((d) => +d.decidedAt)), sources: c.reduce((n, d) => n + d.otherSources.length, 0) }] : []
  }
  const find = s.Booking.find
  s.Booking.find = (f) => { s.builds++; return find(f) }
  s.make = () => createExcelFile({ Booking: s.Booking, file: s.file, now: () => T0, logger: { info() {}, error: (...a) => s.errors.push(a) } })
  s.rows = async () => {
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.readFile(s.file)
    return wb.worksheets[0].getSheetValues().slice(2).map((r) => [r[3], r[9] ?? '', r[11]])
  }
  return s
}

test('excel: written, rebuilt only on a change (undo, new source), restored when deleted; also after a restart', async (t) => {
  const docs = [booking(1), booking(2), { ...booking(3), status: 'review' }]
  const s = await rig(t, docs)
  const box = s.make()
  await box.run()
  assert.deepEqual(await s.rows(), [['P1', '', '=1+1'], ['P2', '', '=1+1']])
  assert.deepEqual(box.state(), { updatedAt: T0, count: 2, problem: null })
  await box.run()
  assert.equal(s.builds, 1, 'nothing changed')
  docs[0].status = 'review'
  docs[1].otherSources.push({ source: 'app' })
  await box.run()
  assert.deepEqual(await s.rows(), [['P2', 'app', '=1+1']])
  await fs.rm(s.file)
  await box.run()
  assert.equal((await s.rows()).length, 1)
  await s.make().run() // its own file is recognised
  assert.deepEqual(s.errors, [])
  assert.deepEqual(await fs.readdir(s.dir), ['bookings.xlsx'], 'no temp file left')
})

test('excel: a workbook of somebody else, or a file that is no workbook, is never replaced', async (t) => {
  const s = await rig(t, [booking(1)])
  const wb = new ExcelJS.Workbook()
  wb.addWorksheet('Accounts').addRow(['mine'])
  await wb.xlsx.writeFile(s.file)
  for (const before of [await fs.readFile(s.file), Buffer.from('not a workbook')]) {
    await fs.writeFile(s.file, before)
    const box = s.make()
    await box.run()
    assert.equal(box.state().problem, 'notOurs')
    assert.deepEqual(await fs.readFile(s.file), before)
  }
})

test('excel: a locked file is kept, reported once and updated once it is free', async (t) => {
  const docs = [booking(1)]
  const s = await rig(t, docs)
  const box = s.make()
  await box.run()
  docs.push(booking(2))
  const rename = fs.rename
  fs.rename = async () => { throw Object.assign(new Error('locked'), { code: 'EBUSY' }) }
  t.after(() => { fs.rename = rename })
  await box.run()
  await box.run()
  assert.equal(box.state().problem, 'locked')
  assert.equal(s.errors.length, 1)
  assert.equal((await s.rows()).length, 1)
  assert.deepEqual(await fs.readdir(s.dir), ['bookings.xlsx'])
  fs.rename = rename
  await box.run()
  assert.equal(box.state().problem, null)
  assert.equal((await s.rows()).length, 2)
})

test('excel: a missing folder is reported, not a crash', async (t) => {
  const s = await rig(t, [booking(1)])
  s.file = path.join(s.dir, 'gone', 'bookings.xlsx')
  const box = s.make()
  await box.run()
  assert.equal(box.state().problem, 'failed')
})

test('excel: MongoDB failing halfway keeps the old file, leaves no temp file, and recovers', async (t) => {
  const docs = [booking(1)]
  const s = await rig(t, docs)
  const box = s.make()
  await box.run()
  docs.push(booking(2))
  const find = s.Booking.find
  s.Booking.find = () => ({ sort() { return this }, lean() { return this }, async *cursor() { yield docs[0]; throw new Error('mongo down') } })
  await box.run()
  assert.equal(box.state().problem, 'failed')
  assert.equal((await s.rows()).length, 1)
  assert.deepEqual(await fs.readdir(s.dir), ['bookings.xlsx'])
  s.Booking.find = find
  await box.run()
  assert.equal((await s.rows()).length, 2)
})
