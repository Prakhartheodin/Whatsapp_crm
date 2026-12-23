import test from 'node:test'
import assert from 'node:assert/strict'
import { createForwarder } from '../backend/jobs/forward.js'
import { fakeModel } from './fake-model.js'

const T0 = Date.UTC(2026, 11, 23, 6)
const quiet = { info() {}, warn() {}, error() {} }
const raw = (n, extra = {}) => ({ _id: `m${n}`, text: ` text ${n}\n`, timestamp: new Date(T0 + n), forwardTo: ['a', 'b'], ...extra })

function rig(docs, results = {}) {
  const s = { t: T0 + 60_000, sent: [], RawMessage: fakeModel(docs) }
  const number = (name) => ({ name, send: async (text, { onStart }) => {
    const r = results[name]?.shift() ?? true
    if (r !== false) { await onStart(); s.sent.push(`${name}:${text}`) }
    return r
  } })
  s.make = () => createForwarder({ RawMessage: s.RawMessage, numbers: () => [number('a'), number('b')], logger: quiet, now: () => new Date(s.t) })
  s.box = s.make()
  return s
}

test('forward: word for word, to every number, oldest first, once', async () => {
  const s = rig([raw(2), raw(1), raw(3, { forwardTo: undefined })])
  await s.box.run()
  await s.box.run()
  assert.deepEqual(s.sent, ['a: text 1\n', 'b: text 1\n', 'a: text 2\n', 'b: text 2\n'])
  assert.deepEqual(await s.box.counts(), { forwardsPending: 0, forwardsDropped: 0 })
})

test('forward: a send that failed is repeated for that number only, also after a restart', async () => {
  const s = rig([raw(1)], { b: [false] })
  await s.box.run()
  assert.deepEqual(s.sent, ['a: text 1\n'])
  assert.deepEqual(await s.box.counts(), { forwardsPending: 1, forwardsDropped: 0 })
  await s.make().run()
  assert.deepEqual(s.sent, ['a: text 1\n', 'b: text 1\n'])
})

test('forward: unknown outcome gives one labelled copy, then it is given up; the next message still goes', async () => {
  const s = rig([raw(1, { forwardTo: ['a'] }), raw(2, { forwardTo: ['a'] })], { a: ['unknown', 'unknown'] })
  await s.box.run()
  assert.equal(s.sent.length, 1)
  await s.box.run()
  assert.match(s.sent[1], /^a:Possible repeat .*\n text 1\n$/)
  assert.equal(s.sent[2], 'a: text 2\n')
  assert.equal(s.sent.length, 3)
  assert.deepEqual(await s.box.counts(), { forwardsPending: 0, forwardsDropped: 1 })
})

test('forward: messages over 2 hours old are dropped and counted, never sent', async () => {
  const s = rig([raw(1)])
  s.t = T0 + 2 * 3600_000 + 1000
  await s.box.run()
  assert.deepEqual(s.sent, [])
  assert.deepEqual(await s.box.counts(), { forwardsPending: 0, forwardsDropped: 1 })
})
