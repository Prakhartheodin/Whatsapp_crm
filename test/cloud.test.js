import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import { cloudSettings, createCloud } from '../backend/chat/cloud.js'
import { chatSettings } from '../backend/chat/settings.js'
import { loadChatState } from '../backend/chat/state.js'
import { createBot } from '../backend/chat/bot.js'
import { createChatSender, resetSenderForTests } from '../backend/whatsapp/send.js'

const env = { WA_CLOUD_TOKEN: 'T'.repeat(60), WA_CLOUD_PHONE_NUMBER_ID: '1234567890', WA_CLOUD_APP_SECRET: 's'.repeat(32), WA_CLOUD_VERIFY_TOKEN: 'v'.repeat(20) }
const STAFF = '919800000002', RAVI = '919800000003', STRANGER = '919800000009'
const tick = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)) }
const sign = (body) => `sha256=${crypto.createHmac('sha256', env.WA_CLOUD_APP_SECRET).update(body).digest('hex')}`
const value = (extra, id = env.WA_CLOUD_PHONE_NUMBER_ID) => JSON.stringify({ object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: id }, ...extra } }] }] })
const text = (from, body, id = 'wamid.1') => ({ messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body } }] })

/** The real webhook on a free port, in front of the real bot; Meta's Graph API is the fake `graph`. */
async function rig(t, { graph = async () => new Response('{}') } = {}) {
  resetSenderForTests()
  const r = { calls: [], logs: [], asked: [] }
  const logger = { info() {}, warn() {}, error: (o, m) => r.logs.push(JSON.stringify(o) + m) }
  const fetchGraph = async (url, init) => { r.calls.push({ url, init, body: JSON.parse(init.body) }); return graph(r.calls.length) }
  const api = createCloud(cloudSettings(env), { fetch: fetchGraph, logger })
  const settings = chatSettings({ chatAllowedNumbers: [STAFF], chatAdminNumbers: [STAFF], chatContacts: [`Ravi:${RAVI}`],
    addonApiUrl: 'http://localhost:1', addonApiKey: 'k'.repeat(40), authDir: 'a', chatAuthDir: 'b' })
  const state = await loadChatState({ findById: () => ({ lean: async () => null }), updateOne: async () => {} }, settings)
  r.sleeps = 0
  const sender = createChatSender(state.mayReceive, { transmit: api.transmit, humanDelay: false, logger, sleep: async () => { r.sleeps++ } })
  const bot = createBot({ settings, state, sender, logger, ask: async (q) => { r.asked.push(q); return 'answer' } })
  const server = http.createServer(api.handler({ onMessages: (b) => bot.onMessages(b, async () => null), onFailed: bot.undelivered }))
  await new Promise((go) => server.listen(0, '127.0.0.1', go))
  t.after(() => server.close())
  const base = `http://127.0.0.1:${server.address().port}`
  r.get = (q) => fetch(`${base}/webhook?${q}`)
  r.post = async (body, signature = sign(body)) => { const res = await fetch(`${base}/webhook`, { method: 'POST', body, headers: { 'x-hub-signature-256': signature } }); await tick(); return res.status }
  r.to = (n) => r.calls.filter((c) => c.body.to === n).map((c) => c.body.text.body)
  return r
}

test('cloud settings: every missing value stops the start and names its variable', () => {
  for (const name of Object.keys(env)) assert.throws(() => cloudSettings({ ...env, [name]: '' }), new RegExp(name))
  assert.throws(() => cloudSettings({ ...env, WA_CLOUD_PHONE_NUMBER_ID: '+91 98000 00001' }), /not the phone number/)
  assert.equal(cloudSettings(env).port, 3100)
})

test('webhook: Meta\'s check needs the verify token; a message needs Meta\'s signature', async (t) => {
  const r = await rig(t)
  const ok = await r.get(`hub.mode=subscribe&hub.verify_token=${env.WA_CLOUD_VERIFY_TOKEN}&hub.challenge=4711`)
  assert.deepEqual([ok.status, await ok.text()], [200, '4711'])
  assert.equal((await r.get('hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=4711')).status, 403)
  const body = value(text(STAFF, 'yarn stock'))
  assert.equal(await r.post(body, 'sha256=' + '0'.repeat(64)), 401)
  assert.equal(await r.post(body, ''), 401)
  assert.equal(await r.post(body.replace('yarn', 'YARN'), sign(body)), 401, 'a changed body no longer matches')
  assert.deepEqual([r.asked, r.calls], [[], []])
})

test('a question is answered through the Graph API, at once, to the person who asked', async (t) => {
  const r = await rig(t)
  assert.equal(await r.post(value(text(STAFF, 'yarn stock'))), 200)
  assert.deepEqual(r.asked, [{ phone: STAFF, messages: [{ role: 'user', text: 'yarn stock' }] }])
  assert.equal(r.calls.length, 1)
  const { url, init, body } = r.calls[0]
  assert.match(url, /^https:\/\/graph\.facebook\.com\/v\d+\.\d\/1234567890\/messages$/)
  assert.equal(init.headers.authorization, `Bearer ${env.WA_CLOUD_TOKEN}`)
  assert.equal(init.redirect, 'error')
  assert.deepEqual(body, { messaging_product: 'whatsapp', recipient_type: 'individual', to: STAFF, type: 'text', text: { preview_url: false, body: 'answer' } })
  assert.equal(r.sleeps, 0, 'no human-like delay on the official API')
  await r.post(value(text(STAFF, 'yarn stock'))) // Meta delivers again
  assert.equal(r.asked.length, 1)
})

test('strangers, other business numbers, senders without a number and unknown kinds get nothing', async (t) => {
  const r = await rig(t)
  await r.post(value(text(STRANGER, 'hi', 'a')))
  await r.post(value(text(STAFF, 'hi', 'b'), '999'))
  await r.post(value({ messages: [{ id: 'c', timestamp: '1', type: 'text', text: { body: 'hi' }, user_id: 'IN.abc' }] }))
  await r.post(value({ messages: [{ from: STAFF, id: 'd', timestamp: String(Date.now() / 1000), type: 'reaction', reaction: { emoji: 'x' } }] }))
  assert.equal(await r.post('not json'), 200)
  assert.deepEqual([r.asked, r.calls], [[], []])
  await r.post(value({ messages: [{ from: STAFF, id: 'e', timestamp: String(Math.floor(Date.now() / 1000)), type: 'audio', audio: { id: '1' } }] }))
  assert.match(r.to(STAFF)[0], /only read text/)
})

test('a draft Meta refuses, or fails to deliver later, is reported to its author; the token is never logged', async (t) => {
  const refuse = (code) => new Response(JSON.stringify({ error: { code, message: 'x' } }), { status: 400 })
  const r = await rig(t, { graph: async (n) => (n === 2 ? refuse(131030) : new Response('{}')) })
  await r.post(value(text(STAFF, '/message Ravi: Order ready', 'a')))
  await r.post(value(text(STAFF, 'send', 'b')))
  assert.match(r.to(STAFF).at(-1), /^Not sent to Ravi: their number is not on the test list/)
  await r.post(value(text(STAFF, '/message Ravi: Order ready', 'c')))
  await r.post(value(text(STAFF, 'send', 'd')))
  assert.equal(r.to(STAFF).at(-1), 'Sent to Ravi.')
  await r.post(value({ statuses: [{ id: 'wamid.x', status: 'failed', recipient_id: RAVI, errors: [{ code: 131047, title: 'Re-engagement message' }] }] }))
  assert.match(r.to(STAFF).at(-1), /^Not delivered to Ravi: WhatsApp only lets me message people who wrote/)
  const n = r.calls.length
  await r.post(value({ statuses: [{ id: 'wamid.x', status: 'failed', recipient_id: RAVI, errors: [{ code: 131047 }] }, { id: 'y', status: 'delivered', recipient_id: STAFF }] }))
  assert.equal(r.calls.length, n, 'told once')
  assert.ok(r.logs.length > 0 && r.logs.every((l) => !l.includes(env.WA_CLOUD_TOKEN) && !l.includes('Order ready')))
})

test('a Graph API outage is "could not confirm", never a silent success', async (t) => {
  const r = await rig(t, { graph: async (n) => (n === 2 ? new Response('', { status: 503 }) : new Response('{}')) })
  await r.post(value(text(STAFF, '/message Ravi: hi', 'a')))
  await r.post(value(text(STAFF, 'send', 'b')))
  assert.match(r.to(STAFF).at(-1), /could not confirm/)
})

test('media: fetched with the token, only from Meta, and never above the limit', async () => {
  const asked = []
  let info = { url: 'https://lookaside.fbsbx.com/x', file_size: '3' }
  const api = createCloud(cloudSettings(env), { logger: { error() {}, warn() {} }, fetch: async (url, init) => {
    asked.push(url)
    assert.equal(init.headers.authorization, `Bearer ${env.WA_CLOUD_TOKEN}`)
    assert.equal(init.redirect, 'error')
    return url.includes('graph.facebook.com') ? Response.json(info) : new Response('abc')
  } })
  const m = (mediaId) => ({ message: { audioMessage: { mediaId } } })
  assert.equal(String(await api.download(m('1234567'), 10)), 'abc')
  info = { url: 'https://lookaside.fbsbx.com/x', file_size: '11' }
  await assert.rejects(api.download(m('1234567'), 10), { problem: 'tooBig' })
  await assert.rejects(api.download(m('../me'), 10))
  const n = asked.length
  for (const url of ['https://evil.example/x', 'http://lookaside.fbsbx.com/x', 'https://evilfbsbx.com/x']) {
    info = { url, file_size: '3' }
    await assert.rejects(api.download(m('1234567'), 10), /unexpected media address/)
  }
  assert.equal(asked.length, n + 3, 'the token never went to another address')
})
