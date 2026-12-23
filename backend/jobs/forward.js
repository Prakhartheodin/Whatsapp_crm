import { REPEAT_LABEL } from '../outputs/index.js'

const TICK_MS = 15_000
const MAX_AGE_MS = 2 * 3600_000 // an older message is not forwarded any more

/**
 * FORWARD_ALL_MESSAGES: sends every captured group message, word for word, to each target number.
 * The queue is raw_messages itself: capture stores `forwardTo` (the numbers still to be sent to) in the same
 * write as the message, so a crash loses nothing. `forwardTried` is written right before a send and cleared
 * with its result: set without a result = unknown outcome, so that number gets one more copy, labelled.
 *
 * Messages go one at a time, oldest first, so a booking alert waits behind at most one of them.
 * Ceiling: the sender's 10 a minute, shared by all numbers and the booking alerts. What cannot go out within
 * 2 hours is dropped, logged and counted; the message itself stays in Raw messages.
 * numbers() -> [{ name, send }], empty when forwarding is off (it can change on the dashboard).
 */
export function createForwarder({ RawMessage, numbers, logger, now = () => new Date() }) {
  const names = () => numbers().map((n) => n.name)
  let timer
  let running = null
  let stopped = false

  async function expire(cutoff) {
    const { modifiedCount } = await RawMessage.updateMany(
      { forwardTo: { $in: names() }, timestamp: { $lt: cutoff } },
      { $set: { forwardTo: [], forwardDropped: now() } },
    )
    if (modifiedCount) logger.error({ messages: modifiedCount }, 'group messages not forwarded within 2 hours; dropped')
  }

  /** false: stop this pass and try again at the next tick. */
  async function forward(doc, { name, send }) {
    const repeat = Boolean(doc.forwardTried?.includes(name))
    const onStart = () => RawMessage.updateOne({ _id: doc._id }, { $addToSet: { forwardTried: name } })
    const result = await send((repeat ? `${REPEAT_LABEL}\n` : '') + doc.text, { onStart })
    if (result !== true && !(result === 'unknown' && repeat)) return false
    const $set = result === true ? undefined : { forwardDropped: now() } // unknown twice: never a third copy
    await RawMessage.updateOne({ _id: doc._id }, { $pull: { forwardTo: name, forwardTried: name }, ...($set && { $set }) })
    if ($set) logger.error({ messageId: String(doc._id) }, 'group message forward given up: outcome unknown twice')
    return true
  }

  async function runOnce() {
    while (!stopped && names().length) {
      const cutoff = new Date(now().getTime() - MAX_AGE_MS)
      await expire(cutoff)
      const doc = await RawMessage.findOne({ forwardTo: { $in: names() }, timestamp: { $gte: cutoff } }).sort({ timestamp: 1 }).lean()
      if (!doc) return
      for (const number of numbers()) {
        if (stopped) return
        if (doc.forwardTo.includes(number.name) && !(await forward(doc, number))) return
      }
    }
  }
  const run = () => (running ??= runOnce()
    .catch((err) => logger.error({ err }, 'forwarding run failed'))
    .finally(() => { running = null }))

  return {
    run,
    /** For /health: messages still to be forwarded, and messages dropped in the last 24 hours. */
    async counts() {
      if (!names().length) return {}
      const [forwardsPending, forwardsDropped] = await Promise.all([
        RawMessage.countDocuments({ forwardTo: { $in: names() } }),
        RawMessage.countDocuments({ forwardDropped: { $gte: new Date(now().getTime() - 86_400_000) } }),
      ])
      return { forwardsPending, forwardsDropped }
    },
    start() {
      run()
      clearInterval(timer)
      timer = setInterval(run, TICK_MS)
      timer.unref()
    },
    stop() {
      stopped = true
      clearInterval(timer)
    },
  }
}
