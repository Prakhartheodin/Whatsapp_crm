import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { nextStep, startWhatsApp, prepareAuthDir, backupCreds, linkWhatsApp, cancelLink, getLink, waState } from '../backend/whatsapp/connection.js'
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

// ---- linking from the dashboard ----
async function linkRig(t, { creds, code = async () => 'ABCD1234' } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  config.authDir = path.join(root, 'auth')
  await fs.mkdir(config.authDir)
  if (creds) await fs.writeFile(path.join(config.authDir, 'creds.json'), JSON.stringify(creds))
  const s = { root, socks: [], phones: [] }
  s.handlers = { webLink: true, makeSocket: () => {
    const sock = { ev: new EventEmitter(), ended: false, end() { sock.ended = true }, requestPairingCode: async (p) => { s.phones.push(p); return code() } }
    s.socks.push(sock)
    return sock
  } }
  s.emit = async (update, sock = s.socks.at(-1)) => { sock.ev.emit('connection.update', update); await new Promise((r) => setTimeout(r, 20)) }
  s.close = (statusCode, sock) => s.emit({ connection: 'close', lastDisconnect: { error: { output: { statusCode } } } }, sock)
  Object.assign(waState, { status: 'needs_link' })
  t.after(() => cancelLink())
  return s
}

test('link: QR code, used (515), then connected; the code is gone afterwards', async (t) => {
  const s = await linkRig(t)
  assert.equal(await linkWhatsApp(s.handlers), true)
  assert.equal(getLink().phase, 'getting')
  await s.emit({ qr: 'one' })
  await s.emit({ qr: 'two' })
  assert.deepEqual(getLink(), { phase: 'qr', qr: 'two' })
  await s.close(515)
  assert.equal(s.socks.length, 2, 'reconnected at once')
  assert.deepEqual(getLink(), { phase: 'linking' })
  await s.emit({ connection: 'open' })
  assert.equal(getLink(), null)
  assert.equal(waState.status, 'open')
  assert.equal(await linkWhatsApp(s.handlers), false, 'nothing to link')
})

test('link: pairing code asked once, for the typed number; switching to QR ends the old socket', async (t) => {
  const s = await linkRig(t)
  await linkWhatsApp(s.handlers, '919876543210')
  await s.emit({ qr: 'a' })
  await s.emit({ qr: 'b' })
  assert.deepEqual(s.phones, ['919876543210'])
  assert.deepEqual(getLink(), { phase: 'code', phone: '919876543210', code: 'ABCD1234' })
  assert.equal(await linkWhatsApp(s.handlers), true)
  assert.equal(s.socks[0].ended, true)
  await s.close(428, s.socks[0]) // late event of the old socket
  await s.emit({ qr: 'c' })
  assert.deepEqual(getLink(), { phase: 'qr', qr: 'c' })
})

test('link: not used in time, no answer, refused pairing code and Cancel all end in needs_link without retrying', async (t) => {
  const s = await linkRig(t, { code: async () => { throw new Error('no') } })
  await linkWhatsApp(s.handlers)
  await s.emit({ qr: 'a' })
  await s.close(408)
  assert.deepEqual([getLink(), waState.status], [{ phase: 'expired' }, 'needs_link'])
  await linkWhatsApp(s.handlers)
  await s.close(408)
  assert.deepEqual([getLink(), waState.status], [{ phase: 'failed' }, 'needs_link'])
  await linkWhatsApp(s.handlers, '919876543210')
  await s.emit({ qr: 'a' })
  assert.deepEqual([getLink(), waState.status], [{ phase: 'failed' }, 'needs_link'])
  await linkWhatsApp(s.handlers)
  assert.equal(cancelLink(), true)
  assert.equal(s.socks.at(-1).ended, true)
  await s.emit({ qr: 'late' })
  assert.deepEqual([getLink(), waState.status], [null, 'needs_link'])
  assert.equal(cancelLink(), false)
  assert.equal(s.socks.length, 4)
})

test('link: a dead session is moved aside, leftovers of an unused pairing code are dropped, a live session is kept', async (t) => {
  let s = await linkRig(t, { creds: { account: {}, dead: 1 } })
  waState.status = 'logged_out'
  await linkWhatsApp(s.handlers)
  const old = (await fs.readdir(s.root)).find((f) => f.startsWith('auth.old-'))
  assert.match(await fs.readFile(path.join(s.root, old, 'creds.json'), 'utf8'), /dead/)
  cancelLink()

  s = await linkRig(t, { creds: { me: { id: 'x' } } })
  await linkWhatsApp(s.handlers)
  await assert.rejects(fs.access(path.join(config.authDir, 'creds.json')))
  cancelLink()

  for (const status of ['replaced', 'blocked']) {
    s = await linkRig(t, { creds: { account: { k: 1 } } })
    waState.status = status
    assert.equal(await linkWhatsApp(s.handlers), true)
    assert.equal(getLink(), null, 'an ordinary reconnect')
    assert.match(await fs.readFile(path.join(config.authDir, 'creds.json'), 'utf8'), /account/)
  }
})

test('link: a service that was never linked waits for the button and opens no socket', async (t) => {
  for (const creds of [undefined, { me: { id: 'x' } }]) {
    const s = await linkRig(t, { creds })
    waState.status = 'connecting'
    await startWhatsApp(s.handlers)
    assert.deepEqual([s.socks.length, waState.status], [0, 'needs_link'])
  }
})
