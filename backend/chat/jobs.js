// Reminders and planned messages, kept in MongoDB so a restart does not lose them.
import { PERIODS, parseWhen, showWhen } from './when.js'

const POLL_MS = 15_000
const MAX_PER_PERSON = 50
const MAX_ASKS = 10 // per person; each one costs an AI call every time
const ASKS_AT_ONCE = 4
const ANSWER_FRESH_MS = 30 * 60_000 // an answer that could not be sent for longer than this is asked for again
const LATE_NOTE_MS = 5 * 60_000 // a reminder later than this says when it was due
const SUMMARY_LATE_MS = 6 * 3600_000 // a morning summary in the evening is of no use
export const NAG_EVERY_MIN = 15
export const NAG_TIMES = 8 // about two hours, then it gives up
const TOO_LATE_MS = 15 * 60_000 // a message to somebody else is not sent later than this: "see you at 5" at 9 is worse than nothing

/**
 * `to` null = a reminder to its author; else a message to a contact, which its author approved with "send".
 * maxAheadMs: how far ahead this route can reach a person (the official API: 24 h after they last wrote).
 */
export function createJobs({ ChatJob, state, logger, now = Date.now, maxAheadMs = Infinity }) {
  let send // bot.deliver, set by start()
  let ready = () => true // bot.ready: whether anything can be sent right now
  let stopped = false
  let compose // bot.compose: the text of a job with a kind, made when it is due; null = nothing to say
  let timer
  let running = null
  const answers = new Map() // for kind 'ask': job and due time -> { text, at }, worked out beside the runs, so a slow answer holds up no reminder
  let asking = 0

  /** -> null when saved, else why not. Throws when MongoDB fails. */
  async function add({ author, to = null, name = null, text, at, repeat = null, kind = null }) {
    if (at <= now()) return 'That time has already passed.'
    if (at - now() > maxAheadMs || (repeat && maxAheadMs < Infinity)) {
      return `On this number I can only plan ${Math.floor(maxAheadMs / 3600_000)} hours ahead, once: WhatsApp does not let me write to people later than that.`
    }
    if ((await ChatJob.countDocuments({ author })) >= MAX_PER_PERSON) return `You already have ${MAX_PER_PERSON} planned. Drop some with /list and /delete.`
    if (kind === 'ask' && (await ChatJob.countDocuments({ author, kind })) >= MAX_ASKS) return `You already have ${MAX_ASKS} automatic answers. Drop some with /list and /delete.`
    await ChatJob.create({ author, to, name, text, at: new Date(at), repeat, status: 'waiting', notice: false, kind, base: null, nagged: 0 })
    return null
  }

  /** Something the author must hear, also when they cannot be reached right now: delivered like a reminder. */
  const tell = (author, text) => ChatJob.create({ author, to: null, name: null, text, at: new Date(now()), repeat: null, status: 'waiting', notice: true })

  /**
   * The daily summary. `at` null switches it off, undefined switches it on at 9 am unless the person chose something before.
   * -> true when it is on because of this call.
   */
  async function summary(author, at) {
    if (maxAheadMs < Infinity) return false // the official API cannot write to people every day
    const chosen = at !== undefined
    const values = { status: at === null ? 'off' : 'waiting', at: new Date(at ?? parseWhen('9 am', now()).at) }
    const fixed = { to: null, name: null, text: 'summary', repeat: 'day', notice: false }
    const result = await ChatJob.updateOne({ author, kind: 'summary' }, chosen ? { $set: values, $setOnInsert: fixed } : { $setOnInsert: { ...values, ...fixed } }, { upsert: true })
      .catch((err) => { if (err.code === 11000) return {}; throw err }) // two at once: the other one made it
    return chosen ? at !== null : result.upsertedCount === 1
  }

  const list = async (author) => (await ChatJob.find({ author, notice: false, status: 'waiting' }).sort({ at: 1 }).lean()).filter((j) => j.kind !== 'summary')

  /** The person's reminder that is nudging them now, the one sent last, or undefined. */
  const nagging = async (author) => (await ChatJob.find({ author, kind: 'nag' }).lean()).filter((j) => j.base).sort((a, b) => b.at - a.at)[0]

  /** Done for now: a repeating reminder comes back at its next time, another one is gone. -> false when it was sent, moved or dropped meanwhile. */
  const finish = async (job) => (job.repeat ? (await again(job, new Date(job.base ?? job.at).getTime())).modifiedCount : (await ChatJob.deleteOne({ _id: job._id, author: job.author })).deletedCount) === 1
  /** Only the author's own, and only while it has not started going out. */
  const remove = async (author, id) => (await ChatJob.deleteOne({ _id: id, author, status: 'waiting' })).deletedCount === 1

  async function drop(job, notice) {
    if (notice) await tell(job.author, notice) // first: a crash in between tells twice rather than never
    await ChatJob.deleteOne({ _id: job._id })
  }

  /** -> the answer once it is there, null when there is none to send, undefined = not yet. */
  function answerFor(job) {
    const key = `${job._id} ${+job.at}`
    const known = answers.get(key)
    if (known) return known.text
    if (asking >= ASKS_AT_ONCE || !ready()) return undefined // no paid lookup for an answer that cannot be sent
    const entry = { text: undefined, at: now() }
    answers.set(key, entry)
    asking++
    compose(job).catch((err) => { logger.error({ err }, 'could not work out an automatic answer'); return null })
      .then((text) => {
        if (text === null && state.paused) return answers.delete(key) // paused in the middle: worked out again after /resume
        Object.assign(entry, { text, at: now() })
      })
      .finally(() => { asking--; return (running ?? Promise.resolve()).then(run) })
    return undefined
  }

  async function one(job) {
    const at = new Date(job.at).getTime()
    const due = showWhen({ at })
    const late = now() - at
    if (!state.mayRead(job.author)) return drop(job) // no longer staff, or blocked
    if (job.to) {
      const why = !state.isKnown(job.to) ? 'they are no longer a contact' : state.isBlocked(job.to) ? 'that number is blocked'
        : late > TOO_LATE_MS ? 'I was paused or offline then, and it is too late now' : null
      if (why) return drop(job, `Not sent to ${job.name} (planned for ${due}): ${why}.\n\n${job.text}`)
    }
    let made
    if (job.kind) {
      made = job.kind !== 'nag' && late > SUMMARY_LATE_MS ? null : job.kind === 'ask' ? answerFor(job) : await compose(job)
      if (made === undefined) return
      if (!made) return job.repeat ? again(job, at) : drop(job, `I could not send you the answer in time (planned for ${due}): ${job.text}`)
    }
    // Marked before the send, so a crash in the middle never sends a contact the same message twice.
    if (!(await ChatJob.findOneAndUpdate({ _id: job._id, at: job.at, status: 'waiting' }, { $set: { status: 'sending' } }, { returnDocument: 'after' }).lean())) return
    const note = !job.to && !job.notice && job.kind !== 'summary' && job.kind !== 'ask' && !job.base && late > LATE_NOTE_MS ? `\n\n(This was due ${due}.)` : ''
    const text = (made ?? (job.to || job.notice ? job.text : `⏰ ${job.text}`)) + note
    const sent = await send(job.to ?? job.author, text, job.to ? { author: job.author, name: job.name } : undefined)
    if (sent === false) return ChatJob.updateOne({ _id: job._id }, { $set: { status: 'waiting' } }) // paused or not connected: next run
    if (sent?.refused) logger.error({ reason: sent.refused }, 'a planned message was refused')
    if (job.to) {
      return drop(job, sent === true ? `Sent to ${job.name}, as planned for ${due}.`
        : sent?.refused ? `Not sent to ${job.name} (planned for ${due}): ${sent.refused}\n\n${job.text}`
          : `I could not confirm the message to ${job.name} (planned for ${due}). Check with them before sending it again.`)
    }
    if (job.kind === 'nag' && job.nagged + 1 < NAG_TIMES) {
      // Only when it was not finished or dropped while it was on its way (`at` changes then, or it is gone).
      return ChatJob.updateOne({ _id: job._id, at: job.at }, { $set: { status: 'waiting', at: new Date(now() + NAG_EVERY_MIN * 60_000), base: job.base ?? job.at, nagged: job.nagged + 1 } })
    }
    if (job.kind === 'nag') return finish(job)
    if (!job.repeat) return drop(job)
    await again(job, at)
  }

  /** Sets a repeating job to its next time, unless its author changed or dropped it meanwhile. */
  async function again(job, at) {
    let next = at
    while (next <= now() || next <= at) next += PERIODS[job.repeat]
    return ChatJob.updateOne({ _id: job._id, at: job.at, status: { $in: ['waiting', 'sending'] } }, { $set: { status: 'waiting', at: new Date(next), base: null, nagged: 0 } })
  }

  const failed = (err) => logger.error({ err }, 'could not send planned messages; trying again')

  /** Left half-done by a crash or a MongoDB failure (runs never overlap, so anything `sending` at the start of one is). A reminder is sent again; a message to a contact is not, its author is told. */
  async function recover() {
    for (const job of await ChatJob.find({ status: 'sending' }).lean()) {
      await (job.to ? drop(job, `I stopped while sending to ${job.name}, so it may or may not have arrived. Check with them.\n\n${job.text}`)
        : ChatJob.updateOne({ _id: job._id }, { $set: { status: 'waiting' } })).catch(failed)
    }
  }

  async function runOnce() {
    await recover()
    const tried = new Set()
    for (const [key, { text, at }] of answers) if (text !== undefined && now() - at > ANSWER_FRESH_MS) answers.delete(key)
    for (;;) { // again, so the author hears at once what happened to a planned message
      if (state.paused) return
      const jobs = (await ChatJob.find({ status: 'waiting', at: { $lte: new Date(now()) } }).sort({ at: 1 }).limit(100).lean()).filter((j) => !tried.has(String(j._id)))
      if (!jobs.length) return
      for (const job of jobs) {
        tried.add(String(job._id))
        if (state.paused) return
        await one(job).catch(failed) // one bad job must not hold up everybody else's
      }
    }
  }
  const run = () => (stopped ? Promise.resolve() : running ??= runOnce()
    .catch(failed)
    .finally(() => { running = null }))

  return {
    add,
    list,
    remove,
    run,
    summary,
    nagging,
    finish,
    start(bot, every = POLL_MS) {
      send = bot.deliver
      compose = bot.compose
      if (bot.ready) ready = bot.ready
      clearInterval(timer)
      timer = setInterval(run, every)
      timer.unref()
    },
    stop() {
      stopped = true // an answer that arrives during shutdown starts no new sends
      clearInterval(timer)
    },
  }
}
