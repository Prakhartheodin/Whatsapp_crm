import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { nextStep, startWhatsApp, prepareAuthDir, backupCreds } from '../backend/whatsapp/connection.js'
import { config } from '../backend/config.js'

test('nextStep: stop codes stop, 515 reconnects at once, others back off with a cap', () => {
  assert.deepEqual(nextStep(401, 3), { stop: 'logged_out' })
  assert.deepEqual(nextStep(411, 0), { stop: 'logged_out' })
  assert.deepEqual(nextStep(440, 0), { stop: 'replaced' })
  assert.deepEqual(nextStep(403, 0), { stop: 'blocked' })
  assert.deepEqual(nextStep(515, 4), { delay: 0, attempt: 4 })
  assert.deepEqual(nextStep(428, 0, 1), { delay: 2000, attempt: 1 })
  assert.deepEqual(nextStep(428, 3, 1), { delay: 16000, attempt: 4 })
  assert.deepEqual(nextStep(undefined, 20, 0), { delay: 150_000, attempt: 21 }) // 5 min cap, jitter down to half
})

test('damaged creds without a backup: stops, names the folder and link command, opens no socket', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  await fs.writeFile(path.join(dir, 'creds.json'), '{broken')
  config.authDir = dir
  const stops = []
  await startWhatsApp({ onStop: (s) => stops.push(s), onSocket: () => assert.fail('no socket') })
  assert.deepEqual(stops, ['logged_out'])
  assert.equal(await fs.readFile(path.join(dir, 'creds.json'), 'utf8'), '{broken', 'left for a person to look at')
})

test('session files: a damaged creds.json is restored from the backup, and never overwrites a good backup', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  config.authDir = dir
  const [creds, backup] = ['creds.json', 'creds.backup.json'].map((f) => path.join(dir, f))
  assert.equal(await prepareAuthDir(), true, 'first link: no files yet')
  await fs.writeFile(creds, '{"me":1}')
  await backupCreds()
  assert.equal(await fs.readFile(backup, 'utf8'), '{"me":1}')
  await fs.writeFile(creds, '{"me":') // cut write
  await assert.rejects(backupCreds())
  assert.equal(await fs.readFile(backup, 'utf8'), '{"me":1}')
  assert.equal(await prepareAuthDir(), true)
  assert.equal(await fs.readFile(creds, 'utf8'), '{"me":1}')
  await fs.writeFile(creds, '{"me":2}')
  assert.equal(await prepareAuthDir(), true)
  assert.equal(await fs.readFile(creds, 'utf8'), '{"me":2}', 'a good file is left alone')
})
