import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createApp } from '../backend/http/server.js'
import { createSettings, toNumber } from '../backend/settings.js'
import { createAdmin } from '../backend/auth/admin.js'
import { hashPassword } from '../backend/auth/password.js'
import { fakeModel } from './fake-model.js'

const PW = 'correct horse battery'
const TOKEN = 't'.repeat(40)
const passwordHash = await hashPassword(PW)
const EMPTY = { targetGroupIds: [], targetNumbers: [], forwardAll: false, excelFile: '' }
const G = '120363000000000001@g.us'

async function start(t) {
  const s = { stored: null, applied: [], changed: [], links: [], link: null, linking: false }
  const Settings = {
    findById: () => ({ lean: async () => s.stored }),
    updateOne: async (f, u) => { s.stored = { ...s.stored, ...u.$set } },
  }
  s.settings = createSettings({ Settings, initial: EMPTY, apply: async (x) => { s.applied.push(x) } })
  s.Admin = fakeModel([{ _id: 'admin', username: 'boss', passwordHash }])
  const app = createApp({
    models: { Admin: s.Admin, Booking: fakeModel(), RawMessage: fakeModel(), IngestKey: fakeModel() },
    config: { apiToken: TOKEN, sessionSecret: 's'.repeat(40), nodeEnv: 'test', targetGroupIds: [], heartbeatMinutes: 120 },
    getHealthState: () => ({ whatsapp: { status: 'connecting', since: new Date() }, groupNames: new Map(), lastMessageAt: new Map(),
      heartbeat: {}, outputs: {}, outputCounts: async () => ({}) }),
    logger: { error() {}, warn() {}, info() {} },
    setup: {
      settings: s.settings, whatsapp: () => ({ status: 'needs_link', since: null, number: null }), getLink: () => s.link,
      isLinking: () => s.linking, link: async (phone) => { s.links.push(phone); return true }, cancel: () => s.linking,
      groups: async () => null, groupName: () => undefined, sent: () => ({}), excel: () => null, excelExample: 'x.xlsx',
      changed: (what) => s.changed.push(what),
    },
  })
  const server = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)) })
  t.after(() => server.close())
  s.call = async (p, body, cookie = s.cookie) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', ...cookie },
    })
    return { status: res.status, body: await res.json(), headers: res.headers }
  }
  s.login = async (password = PW) => ({ cookie: (await s.call('/login', { username: 'boss', password }, {})).headers.get('set-cookie')?.split(';')[0] })
  s.cookie = await s.login()
  return s
}

test('setup: only a logged-in admin, never the API token; answers are not cached', async (t) => {
  const s = await start(t)
  for (const [p, body] of [['/api/setup'], ['/api/setup', EMPTY], ['/api/whatsapp/link', {}], ['/api/whatsapp/cancel', {}], ['/api/whatsapp/groups']]) {
    assert.equal((await s.call(p, body, {})).status, 401, p)
    assert.equal((await s.call(p, body, { 'x-api-token': TOKEN })).status, 403, p)
  }
  const res = await s.call('/api/setup')
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  assert.equal(res.body.updatedAt, null)
})

test('setup: the password is asked for numbers, forwarding and Excel, not for groups; nothing is stored without it', async (t) => {
  const s = await start(t)
  assert.equal((await s.call('/api/setup', { ...EMPTY, targetGroupIds: [G] })).status, 200)
  assert.deepEqual(s.changed, [])
  const next = { ...EMPTY, targetGroupIds: [G], targetNumbers: ['98765 43210'] }
  const stored = structuredClone(s.stored)
  assert.deepEqual([(await s.call('/api/setup', next)).body.reason, (await s.call('/api/setup', { ...next, password: 'nope' })).body.reason],
    ['passwordNeeded', 'wrongPassword'])
  assert.deepEqual(s.stored, stored)
  const ok = await s.call('/api/setup', { ...next, password: PW })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body.settings.targetNumbers, ['919876543210'])
  assert.ok(ok.body.updatedAt)
  assert.deepEqual(s.changed, ['WhatsApp numbers'])
  assert.ok(!JSON.stringify(s.stored).includes(PW))
  for (const change of [{ forwardAll: true }, { targetNumbers: [] }, { excelFile: path.join(os.tmpdir(), 'b.xlsx') }]) {
    assert.equal((await s.call('/api/setup', { ...next, ...change })).body.reason, 'passwordNeeded', JSON.stringify(change))
  }
})

test('setup: while every message is forwarded, adding a group needs the password; removing one does not', async (t) => {
  const s = await start(t)
  const on = { ...EMPTY, targetGroupIds: [G], targetNumbers: ['919876543210'], forwardAll: true }
  assert.equal((await s.call('/api/setup', { ...on, password: PW })).status, 200)
  const more = { ...on, targetGroupIds: [G, '120363000000000002@g.us'] }
  assert.equal((await s.call('/api/setup', more)).body.reason, 'passwordNeeded')
  assert.deepEqual(s.stored.targetGroupIds, [G])
  assert.equal((await s.call('/api/setup', { ...more, password: PW })).status, 200)
  assert.equal(s.changed.at(-1), 'groups to forward')
  assert.equal((await s.call('/api/setup', on)).status, 200)
})

test('setup: wrong passwords share the login limit', async (t) => {
  const s = await start(t)
  for (let i = 0; i < 5; i++) assert.equal((await s.call('/api/whatsapp/link', { password: 'nope' })).status, 403)
  const res = await s.call('/api/whatsapp/link', { password: PW })
  assert.equal(res.status, 429)
  assert.ok(res.body.retryAfterSec > 0)
  assert.equal((await s.login()).cookie, undefined)
  assert.deepEqual(s.links, [])
})

test('setup: linking needs the password, switching the kind of code under way does not', async (t) => {
  const s = await start(t)
  assert.equal((await s.call('/api/whatsapp/link', {})).body.reason, 'passwordNeeded')
  assert.equal((await s.call('/api/whatsapp/link', { password: PW })).status, 200)
  s.linking = true
  assert.equal((await s.call('/api/whatsapp/link', { phone: '98765 43210' })).status, 200)
  assert.deepEqual(s.links, [undefined, '919876543210'])
  assert.deepEqual(s.changed, ['linking WhatsApp'])
  assert.equal((await s.call('/api/whatsapp/link', { phone: '12' })).body.field, 'number')
})

test('setup: the codes are only in /api/setup, never in /health', async (t) => {
  const s = await start(t)
  s.link = { phase: 'qr', qr: 'SECRET-QR' }
  const { qr } = (await s.call('/api/setup')).body.link
  assert.ok(qr.length >= 21 && qr.every((row) => /^[01]+$/.test(row) && row.length === qr.length))
  s.link = { phase: 'code', phone: '919876543210', code: 'ABCD1234' }
  assert.equal((await s.call('/api/setup')).body.link.code, 'ABCD1234')
  assert.doesNotMatch(JSON.stringify((await s.call('/health')).body), /ABCD1234|link/)
})

test('sessions: logout ends them on every device, and so does a new password', async (t) => {
  const s = await start(t)
  const other = await s.login()
  assert.equal((await s.call('/logout', {})).status, 200)
  assert.equal((await s.call('/api/me')).status, 401)
  assert.equal((await s.call('/api/me', undefined, other)).status, 401)
  const again = await s.login()
  assert.equal((await s.call('/api/me', undefined, again)).status, 200)
  await s.call('/logout', {}, { 'x-api-token': TOKEN })
  assert.equal((await s.call('/api/me', undefined, again)).status, 200, 'the API token cannot log people out')
  s.Admin.findByIdAndUpdate = async (id, u) => Object.assign(s.Admin.docs[0], u)
  await createAdmin(s.Admin, { username: 'boss', password: 'another long password', reset: true })
  assert.equal((await s.call('/api/me', undefined, again)).status, 401)
})

test('settings: numbers are normalised, wrong ones are refused with a reason', () => {
  for (const v of ['9876543210', '09876543210', '+91 98765-43210', '919876543210']) assert.equal(toNumber(v), '919876543210', v)
  assert.equal(toNumber('+44 7700 900123'), '447700900123')
  for (const [v, why] of [['+91 98111 222', /too short/], ['+91 98765 432101', /too long/], ['12', /too short/], ['abc', /not a phone/], ['', /not a phone/],
    ['011 2345 6789', /country code/], [5, /Invalid/]]) {
    assert.throws(() => toNumber(v, 1), (e) => why.test(e.message) && e.status === 400 && e.details.index === 1, String(v))
  }
})

test('settings: what is refused names its field; the stored settings win over .env after a restart', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'setup-'))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  const mine = path.join(dir, 'mine.xlsx')
  await fs.writeFile(mine, 'not ours')
  const s = await start(t)
  const save = (x) => s.settings.save({ ...EMPTY, ...x }, async () => {})
  for (const [x, field] of [[{ forwardAll: true }, 'forward'], [{ excelFile: 'b.xlsx' }, 'excel'], [{ excelFile: path.join(dir, 'b.csv') }, 'excel'],
    [{ excelFile: path.join(dir, 'no', 'b.xlsx') }, 'excel'], [{ excelFile: mine }, 'excel'], [{ excelFile: '\\\\server\\share\\b.xlsx' }, 'excel'],
    [{ targetNumbers: [1, 2, 3, 4, 5, 6].map((n) => `+91987654321${n}`) }, 'number'], [{ targetGroupIds: ['x'] }, undefined]]) {
    await assert.rejects(save(x), (e) => e.status === 400 && e.details?.field === field, JSON.stringify(x))
  }
  assert.equal(s.stored, null)
  const file = path.join(dir, 'b.xlsx')
  await save({ excelFile: `"${file}"`, targetGroupIds: [G, G] })
  const again = createSettings({ Settings: { findById: () => ({ lean: async () => s.stored }) }, initial: { ...EMPTY, targetNumbers: ['1'] }, apply: async () => {} })
  assert.equal(await again.load(), true)
  assert.deepEqual(again.get(), { ...EMPTY, targetGroupIds: [G], excelFile: file })
})
