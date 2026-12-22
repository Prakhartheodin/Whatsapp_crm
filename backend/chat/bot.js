import { extractText } from '../whatsapp/capture.js'
import { toWhatsApp } from './addon.js'
import { agreeDay, agreeWhen, dayStart, parseDay, parseWhen, showDay, showWhen } from './when.js'
import { mediaIn } from './media.js'
import { MAX_NOTE } from './notes.js'
import { hasSecret } from './secret.js'
import { NAG_TIMES } from './jobs.js'
import { isCancel, isDone, isSend, isYes, languageOf, say } from './language.js'

const MAX_AGE_MS = 2 * 60_000 // older messages (sent while the bot was offline) are not answered...
const PAUSE_AGE_MS = 24 * 3600_000 // ...except /pause: stopping late is better than not stopping
const DRAFT_MS = 30 * 60_000
const HISTORY_MS = 30 * 60_000
const HISTORY_MESSAGES = 6 // 3 questions with their answers
const MAX_TEXT = 1000
const MAX_WAITING = 3 // questions per person, including the one being answered
const PER_MINUTE = 10 // messages per person
const QUESTIONS_PER_HOUR = 30 // per person; each one costs an OpenAI call
const SEARCHES_PER_HOUR = 10 // per person; one costs about as much as many questions
const WEB = Symbol('web') // a question typed after /web: goes to the search as it is
const REMOVES = new Set(['finish_task', 'finish_reminder', 'forget'])
const FILE_TEXT = /^\[(?:Photo|PDF)/m // how open() marks what was read from a file
const MEDIA = new Set(['audioMessage', 'imageMessage', 'videoMessage', 'documentMessage', 'stickerMessage'])

const HELP = `Ask me about production orders, yarn stock, warehouse stock or warehouse orders.
English, हिंदी ya Hinglish, jaise aap likhte hain. Voice note, photo ya PDF bhi bhej sakte hain.

/remind tomorrow 9am: call the yarn supplier
   also: 5pm, in 20 minutes, 24 dec 6pm, every day 9am, kal subah saade 9 baje, roz shaam 6 baje
/nag 5pm: medicine   the same, but again every 15 minutes until you write done (or ho gaya)
/auto every day 9am: yarn stock kitna hai   I look it up at that time and send you the answer
/list   your reminders, planned messages and automatic answers;   /delete 2   drops number 2

/task friday: collect payment from Ravi   (the day is optional)
/tasks   what is pending;   /done 2   number 2 is done;   /summary 8:30 am or off   the daily summary

/note Ravi ko sirf cotton chahiye   I remember it;   /notes   shows all;   /forget 2   drops number 2

/web cotton yarn rate today   I search the internet and give the links

/message Name: text   prepare a message to a contact; I show it to you first
/message Name, tomorrow 9am: text   the same, sent at that time
send / cancel   send or drop that draft (or bhejo / mat bhejo, भेजो / मत भेजो)
/pause   stop me for EVERYONE; only an admin can turn me back on
/status   no answer from me? check if I am paused
Admins: /resume, /block number, /unblock number`

// What the operator should check, by HTTP status. 422 and 409 are about one user's phone number.
const ADDON_HELP = {
  401: 'ADDON_API_KEY differs from WHATSAPP_BOT_API_KEY in the Addon backend',
  404: 'ADDON_API_URL is wrong, or that Addon version has no /v1/ai/whatsapp',
  409: 'two Addon users have this phone number',
  422: 'no Addon user has this phone number',
  503: 'WHATSAPP_BOT_API_KEY is not set in the Addon backend',
}

// In the owner's chat with themselves both sides look the same, so the assistant signs what it writes there.
// The signature is also how it knows its own messages when WhatsApp hands them back: without it, it would answer itself.
const LABEL = '*Assistant*\n'

const userJid = /^(\d+)(?::\d+)?@s\.whatsapp\.net$/

/** Phone number of a private chat, or null. WhatsApp may give a LID (a hidden id) instead of the number. */
export async function senderNumber(key, pnForLid) {
  for (const jid of [key.remoteJid, key.remoteJidAlt]) {
    const digits = userJid.exec(jid ?? '')?.[1]
    if (digits) return digits
  }
  return userJid.exec((await pnForLid(key.remoteJid)) ?? '')?.[1] ?? null
}

const isPrivate = (jid) => /@(s\.whatsapp\.net|lid)$/.test(jid ?? '')

/**
 * The chat assistant. The model only ever answers the person who asked: drafts are made and approved
 * by typed commands, so nothing in a question, a stock record or an answer can send a message.
 * think: the brain (ai.js), which works out what a message wants; without it every question goes to `ask` (Addon).
 * search({ query, language, today }) -> text (web.js); without it there is no web search.
 * media: { download(message, max) -> bytes, read(media, bytes, question) -> text } for voice notes, photos and PDFs, or
 * undefined when there is no OpenAI key. What was read is only ever a question: it cannot run a command or approve a draft.
 * self() -> { number, lid } of the linked account, or null. When the owner links their own number, they use the
 * assistant in their "Message yourself" chat; what they write in any other chat is never read.
 */
export function createBot({ settings, state, sender: whatsapp, ask, think, search, jobs, tasks, notes, media, logger, now = Date.now, self = () => null }) {
  const isSelf = (number) => number === self()?.number
  const sender = { send: (number, text, options) => whatsapp.send(number, isSelf(number) ? LABEL + text : text, options) }
  const people = new Map() // number -> conversation, in memory: a restart clears drafts and history
  const outgoing = new Map() // contact number -> who messaged them lately; the official API can report a failure later
  const seen = new Set() // message ids; WhatsApp can deliver twice after a reconnect

  function person(number) {
    if (!people.has(number)) people.set(number, { draft: null, history: [], lastAt: 0, waiting: 0, chain: Promise.resolve(), times: [], questions: [], searches: [], listed: [], listedTasks: [], listedNotes: [], language: null })
    return people.get(number)
  }

  const remember = (to, from) => outgoing.set(to, [...(outgoing.get(to) ?? []).filter((s) => s.author !== from.author && now() - s.at <= DRAFT_MS), { ...from, at: now() }])

  function firstTime(id) {
    if (seen.has(id)) return false
    seen.add(id)
    if (seen.size > 1000) seen.delete(seen.values().next().value)
    return true
  }

  /** Counts one event; true while within `max` per `ms`. */
  function within(times, max, ms) {
    while (times.length && now() - times[0] >= ms) times.shift()
    if (times.length >= max) return false
    times.push(now())
    return true
  }

  const reply = (number, text) => sender.send(number, text)
  const control = (number, text) => sender.send(number, text, { control: true })

  async function draftMessage(number, p, text) {
    // "Ravi, tomorrow 9:30 am: text": the colon inside a time does not end it.
    const planned = /^\/message\s+([^:,]+),\s*([^\n]+?):(?!\d\d)\s*([\s\S]+)$/i.exec(text)
    const match = planned ? [text, planned[1], planned[3]] : /^\/message\s+([^:]+):\s*([\s\S]+)$/i.exec(text)
    if (!match) return reply(number, 'Write it like this:\n/message Ravi: Your order is ready')
    const contact = settings.contacts.get(match[1].trim().toLowerCase())
    if (!contact) {
      const names = [...settings.contacts.values()].map((c) => c.name).join(', ')
      return reply(number, `I do not have that contact. ${names ? `I can message: ${names}` : 'No contacts are set up yet.'}`)
    }
    if (state.isBlocked(contact.number)) return reply(number, `${contact.name} is blocked, so I cannot message them.`)
    const when = planned && parseWhen(planned[2], now())
    if (planned && !when) return reply(number, say(p.language, 'badTime'))
    if (when?.repeat) return reply(number, 'I can repeat reminders to you, but not messages to other people.')
    if (when && hasSecret(match[2])) return reply(number, say(p.language, 'secret')) // a planned one is stored, and the brain sees it
    const draft = { ...contact, text: match[2], at: now(), due: when?.at, shown: false }
    p.draft = draft // replaces an older draft
    const sent = await reply(number, `${say(p.language, 'draft', `${contact.name} (…${contact.number.slice(-4)})`, when && showWhen(when), draft.text)} ${say(p.language, isSelf(number) ? 'fromYou' : 'fromHere')}`)
    if (sent === true) draft.shown = true
    else if (p.draft === draft) p.draft = null // never approve a draft its author may not have seen
  }

  async function approve(number, p) {
    const draft = p.draft
    if (!draft || now() - draft.at > DRAFT_MS) {
      p.draft = null
      return reply(number, say(p.language, 'noDraft'))
    }
    if (!draft.shown) return reply(number, 'Your latest draft is still on its way to you. Read it, then reply *send*.')
    p.draft = null // first, so a second "send" cannot send it twice
    if (draft.due) {
      const problem = await jobs.add({ author: number, to: draft.number, name: draft.name, text: draft.text, at: draft.due })
        .catch((err) => { logger.error({ err }, 'could not save a planned message'); return 'I could not save it. Try again in a minute.' })
      return reply(number, problem ? `Not planned: ${problem}` : say(p.language, 'planned', draft.name, showWhen({ at: draft.due })))
    }
    const sent = await sender.send(draft.number, draft.text)
    if (sent === true) {
      remember(draft.number, { author: number, name: draft.name })
      return reply(number, say(p.language, 'sent', draft.name))
    }
    if (sent?.refused) return reply(number, `Not sent to ${draft.name}: ${sent.refused}`)
    if (sent === 'unknown') return reply(number, `I could not confirm the message to ${draft.name}. Check with them before sending it again.`)
    p.draft ??= draft
    const why = state.isBlocked(draft.number) ? 'that number is blocked' : 'WhatsApp was not connected or too many messages were waiting'
    return reply(number, `Not sent to ${draft.name}: ${why}.${p.draft === draft ? ' Reply *send* to try again.' : ''}`)
  }

  /** Saves a reminder to the person themselves; the reply shows the time as it was understood. */
  async function saveReminder(number, p, when, text, kind = null) {
    if (hasSecret(text)) return say(p.language, 'secret')
    const problem = await jobs.add({ author: number, text, ...when, kind })
    return problem ?? say(p.language, { nag: 'remindNag', ask: 'regular' }[kind] ?? 'remind', showWhen(when), text)
  }

  async function remind(number, p, text) {
    const match = /^\/(?:remind|nag|auto)\s+([^\n]+?):(?!\d\d)\s*([\s\S]+)$/i.exec(text)
    if (!match) return reply(number, 'Write it like this:\n/remind tomorrow 9am: call the yarn supplier')
    const when = parseWhen(match[1], now())
    if (!when) return reply(number, say(p.language, 'badTime'))
    return reply(number, await saveReminder(number, p, when, match[2], /^\/nag/i.test(text) ? 'nag' : /^\/auto/i.test(text) ? 'ask' : null))
  }

  async function listJobs(number, p, from) {
    const found = await jobs.list(number)
    p.listed = found.map((j) => j._id) // /delete 2 means number 2 of the list this person last saw
    if (!found.length) return reply(number, 'Nothing planned.')
    return reply(number, `${fit(found.map((j, i) => `${i + 1}. ${showWhen({ at: j.base ?? j.at, repeat: j.repeat })}${j.to ? `, to ${j.name}` : ''}${{ nag: ', until done', ask: ', I send the answer' }[j.kind] ?? ''}: ${j.text.slice(0, 100)}`), '/list', from)}\n\nDrop one with /delete and its number.`)
  }

  async function deleteJob(number, p, argument) {
    const id = /^\d+$/.test(argument) ? p.listed[argument - 1] : undefined
    if (!id) return reply(number, 'Send /list first, then /delete and the number of the line.')
    return reply(number, (await jobs.remove(number, id)) ? 'Dropped.' : 'That one is already gone: sent, being sent, or dropped.')
  }

  async function adminCommand(number, command, argument) {
    if (!settings.admins.has(number)) return control(number, 'Only an admin can do that.')
    if (command === '/resume') {
      return control(number, (await state.resume()) ? 'Sending is on again.' : 'Still paused: the change could not be saved. Try again.')
    }
    const target = argument.replace(/[\s+-]/g, '')
    if (!/^\d{8,15}$/.test(target)) return control(number, `Write the number with its country code:\n${command} 919876543210`)
    if (command === '/unblock') {
      return control(number, (await state.unblock(target)) ? 'Unblocked.' : 'Still blocked: the change could not be saved. Try again.')
    }
    if (settings.admins.has(target)) return control(number, 'Admins cannot be blocked here. Remove the number from CHAT_ADMIN_NUMBERS in the assistant\'s .env file, then restart it.')
    if (!state.isKnown(target)) return control(number, 'That is not a staff or contact number, so nothing was blocked. Include the country code, e.g. 919876543210.')
    return control(number, (await state.block(target))
      ? 'Blocked. I no longer read or message that number.'
      : 'Blocked for now, but it could not be saved: a restart would undo it. Send the command again.')
  }

  /** A voice note, photo or PDF as the text of a question, or null when the person was answered already. */
  async function open(number, p, { message, file, caption }) {
    const typed = p.language
    if (hasSecret(caption ?? '')) return void await reply(number, say(p.language, 'secret'))
    let read
    try {
      const bytes = await media.download(message, file.max)
      if (state.paused || !state.mayRead(number)) return null // before anything goes to OpenAI
      read = await media.read(file, bytes, caption)
    } catch (err) {
      if (err.problem !== 'tooBig') logger.error({ err, status: err.status }, 'could not read a voice note, photo or PDF')
      await reply(number, say(p.language, err.problem === 'tooBig' ? 'tooBig' : 'notOpened'))
      return null
    }
    if (file.kind !== 'voice') {
      p.language = languageOf(caption ?? '') ?? p.language
      const mark = caption ? '' : { hinglish: ', Roman', hi: ', Hindi' }[typed] ?? ''
      return { text: `${caption ?? ''}\n[${file.kind === 'pdf' ? 'PDF' : 'Photo'}${mark}] ${read || 'nothing readable'}`.trim() }
    }
    if (!/[\p{L}\p{N}]/u.test(read)) {
      await reply(number, say(p.language, 'notHeard'))
      return null
    }
    // Speech has no script: somebody who types Hinglish keeps getting Hinglish.
    if (typed !== 'hinglish') p.language = languageOf(read) ?? p.language
    if (isCancel(read)) {
      const had = p.draft
      p.draft = null
      await reply(number, say(p.language, had ? 'dropped' : 'nothingToDrop'))
      return null
    }
    if (p.draft && now() - p.draft.at <= DRAFT_MS && (isSend(read) || (isYes(read) && !isDone(read)))) {
      await reply(number, say(p.language, 'typeIt', p.draft.name))
      return null
    }
    return { text: `[Voice note${typed === 'hinglish' ? ', Roman' : ''}] ${read}`, heard: `🎤 "${read.length > 200 ? `${read.slice(0, 200)}…` : read}"\n\n` }
  }

  /**
   * number -> item, by the numbers of the list this person last saw: "2 ho gaya" means what stood there as 2, also when
   * the list changed since. What is new comes after it.
   */
  function byNumber(shown, current) {
    const id = (x) => String(x._id ?? x)
    const items = new Map()
    shown.forEach((s, i) => { const item = current.find((c) => id(c) === id(s)); if (item) items.set(i + 1, item) })
    const known = new Set(shown.map(id))
    current.filter((c) => !known.has(id(c))).forEach((c, i) => items.set(shown.length + 1 + i, c))
    return items
  }
  const lines = (items, text) => [...items].map(([n, item]) => `${n}. ${text(item)}`)
  const taskText = (t) => t.text + (t.due ? ` (by ${showDay({ at: +t.due, dayOnly: t.dayOnly })})` : '')

  const failedAt = (from) => (err) => { throw Object.assign(err, { from }) } // so the log names the service that failed

  const clock = (options) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', ...options }).format(new Date(now()))

  /** The reply shows the search words, so a person sees what left for the internet. */
  async function searchWeb(p, words, said) {
    if (!search) return say(p.language, 'noWeb')
    if (hasSecret(words ?? '')) return say(p.language, 'secret')
    // The AI chose the words and has seen notes, tasks and earlier answers. A contact's name or a number that this
    // person did not write themselves just now does not leave; a year may.
    const own = said.toLowerCase()
    let query = words ?? ''
    for (const { name } of settings.contacts.values()) if (!own.includes(name.toLowerCase())) query = query.split(new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[^\p{L}\p{N}\s]/gu, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu')).join(' ')
    query = query.split(/\s+/).filter((w) => !/\d\D?\d\D?\d/.test(w) || /^\D?20\d\d/.test(w) || own.includes(w.toLowerCase())).join(' ').trim().slice(0, 200)
    if (!query) return say(p.language, 'noAnswer')
    if (!within(p.searches, SEARCHES_PER_HOUR, 3600_000)) return say(p.language, 'webFull')
    return `🌐 ${query}\n\n${await search({ query, language: p.language, today: clock() }).catch(failedAt('Web search'))}`
  }

  /**
   * The brain works out what is wanted; the code below does it and words the reply, so a reply never claims something
   * that did not happen. file: the message holds text from a photo or PDF, which somebody else may have written: it can add
   * something when the person asks for it in the caption, but never change or remove. Without a caption it starts nothing.
   */
  async function decide(number, p, messages, { file, caption }) {
    const current = await Promise.all([tasks.list(number), notes.list(number), jobs.list(number)]).catch(failedAt('MongoDB'))
    const [open, known, planned] = [p.listedTasks, p.listedNotes, p.listed].map((shown, i) => byNumber(shown, current[i]))
    const consider = (given) => think({
      messages: given,
      now: clock({ hour: 'numeric', minute: '2-digit', hour12: true }),
      web: Boolean(search),
      tasks: lines(open, taskText),
      notes: lines(known, (n) => n.text),
      reminders: lines(planned, (j) => `${j.text.slice(0, 200)} (${showWhen({ at: +(j.base ?? j.at), repeat: j.repeat })}${j.to ? `, message to ${j.name}` : ''}${j.base ? ', nudging them now' : ''}${j.kind === 'ask' ? ', a question I answer then' : ''})`),
    }, file ? { only: caption ? ['look_up_addon', 'set_reminder', 'add_task', 'remember'] : [] } : {}).catch(failedAt('OpenAI'))
    let { answer, action } = await consider(messages)
    // Text of an earlier photo or PDF is still in the conversation. To change or remove something, the brain must come
    // to that from this person's own latest message alone.
    if (!file && action && (REMOVES.has(action.name) || action.replaces) && messages.slice(0, -1).some((m) => FILE_TEXT.test(m.text))) {
      if (state.paused || !state.mayRead(number)) return null
      ;({ answer, action } = await consider(messages.slice(-1)))
    }
    if (state.paused || !state.mayRead(number)) return null // meanwhile
    if (!action) return answer
    if (action.name === 'look_up_addon') return ask({ phone: number, messages })
    if (action.name === 'search_web') return searchWeb(p, action.query, messages.at(-1).text)
    const said = messages.at(-1).text
    const what = action.text?.trim().slice(0, MAX_TEXT)
    const replaced = (items) => (file ? undefined : items.get(action.replaces))
    const actions = {
      async set_reminder() {
        const when = agreeWhen(action, said, now())
        return when && what ? saveReminder(number, p, when, what, action.untilDone ? 'nag' : null) : say(p.language, 'badTime')
      },
      async send_regularly() {
        const when = agreeWhen(action, said, now())
        return when && what ? saveReminder(number, p, when, what, 'ask') : say(p.language, 'badTime')
      },
      async list_reminders() { await listJobs(number, p) },
      async finish_reminder() {
        const job = planned.get(action.number)
        if (!job || (job.to && !action.forever)) return void await listJobs(number, p) // "Ravi's is done" must not drop an unsent message to Ravi
        // Today's was sent already, so `at` is the next one: nothing to finish, and that one must still come.
        if (!action.forever && job.repeat && !job.base && dayStart(+job.at) > dayStart(now())) return say(p.language, 'nextTime', showWhen({ at: +job.at }), job.text)
        const ok = await (action.forever ? jobs.remove(number, job._id) : jobs.finish(job))
        return ok ? say(p.language, action.forever ? 'reminderGone' : 'taskDone', job.text) : 'That one is already gone: sent, being sent, or dropped.'
      },
      async add_task() {
        const due = action.said || action.when ? agreeDay(action, now()) : null
        if (!what || (!due && (action.said || action.when))) return say(p.language, 'badDay')
        const old = replaced(open)
        if (!old) return addTask(number, p, what, due)
        await tasks.change(number, old._id, what, due)
        return say(p.language, 'changed', taskText(old), taskText({ ...old, text: what, ...(due && { due: due.at, dayOnly: due.dayOnly }) }))
      },
      list_tasks: () => showTasks(number, p),
      async finish_task() {
        const task = open.get(action.number)
        if (!task) return showTasks(number, p)
        await tasks.remove(number, task._id)
        return say(p.language, 'taskDone', task.text)
      },
      async remember() {
        if (!what) return say(p.language, 'noAnswer')
        return addNote(number, p, what, replaced(known))
      },
      list_notes: () => showNotes(number, p),
      async forget() {
        const note = known.get(action.number)
        if (!note) return showNotes(number, p)
        await notes.remove(number, note._id)
        p.wipe = true
        return say(p.language, 'forgotten', note.text)
      },
    }
    return actions[action.name]().catch(failedAt('MongoDB'))
  }

  async function addTask(number, p, text, due) {
    if (hasSecret(text)) return say(p.language, 'secret')
    if (!(await tasks.add(number, text, due))) return say(p.language, 'tasksFull')
    // The first task switches the morning summary on. The task is saved either way, so a failure here is not the person's.
    const first = await jobs.summary(number).catch((err) => { logger.error({ err }, 'could not switch the summary on') })
    return say(p.language, 'taskAdded', text, due && showDay(due)) + (first ? `\n\n${say(p.language, 'summaryOn')}` : '')
  }

  async function addNote(number, p, text, old) {
    if (hasSecret(text)) return say(p.language, 'secret')
    if (text.length > MAX_NOTE) return `Keep a note under ${MAX_NOTE} characters.`
    if (old) {
      await notes.change(number, old._id, text)
      return say(p.language, 'changed', old.text, text)
    }
    return say(p.language, (await notes.add(number, text)) ? 'noted' : 'notesFull', text)
  }

  async function showNotes(number, p, from) {
    const known = await notes.list(number)
    p.listedNotes = known // /forget 2 means number 2 of the list this person last saw
    return known.length ? say(p.language, 'notes', fit(known.map((n, i) => `${i + 1}. ${n.text}`), '/notes', from)) : say(p.language, 'noNotes')
  }

  async function noteCommand(number, p, command, rest) {
    if (command === '/notes') return showNotes(number, p, rest)
    if (command === '/note') return rest ? addNote(number, p, rest) : 'Write it like this:\n/note Ravi only wants cotton'
    const note = /^\d+$/.test(rest) ? p.listedNotes[rest - 1] : undefined
    if (!note) return 'Send /notes first, then /forget and the number of the line.'
    p.history = []
    return (await notes.remove(number, note._id)) ? say(p.language, 'forgotten', note.text) : 'That one is already gone.'
  }

  /** As many whole lines as fit in one message, starting at `from`; says how to see the rest. */
  function fit(all, command, from = 1) {
    const first = Math.min(Math.max(Number(from) || 1, 1), all.length) - 1
    let end = first
    for (let size = 0; end < all.length && (size += all[end].length + 1) <= 3000; end++);
    return all.slice(first, end).join('\n') + (end < all.length ? `\n… +${all.length - end}: ${command} ${end + 1}` : '')
  }

  function taskLines(language, open) {
    const today = dayStart(now())
    return open.map((t, i) => {
      const day = t.due && showDay({ at: +t.due, dayOnly: t.dayOnly })
      const mark = !t.due ? '' : +t.due < now() ? ` ⚠️ ${say(language, 'late')}` : dayStart(+t.due) === today ? ` (${say(language, 'today')})` : ''
      return `${i + 1}. ${t.text.slice(0, 150)}${day ? `, ${day}${mark}` : ''}`
    })
  }

  async function showTasks(number, p, from) {
    const open = await tasks.list(number)
    p.listedTasks = open // /done 2 means number 2 of the list this person last saw
    return open.length ? say(p.language, 'tasks', fit(taskLines(p.language, open), '/tasks', from)) : say(p.language, 'noTasks')
  }

  /** The answer to a question somebody wants regularly. It can only look things up, whatever the question says. */
  async function automatic(job, p) {
    const language = languageOf(job.text) ?? p.language
    const messages = [{ role: 'user', text: job.text }]
    const work = async () => {
      if (!think) return ask({ phone: job.author, messages })
      const { action } = await think({ messages, now: clock({ hour: 'numeric', minute: '2-digit', hour12: true }), web: Boolean(search), tasks: [], notes: [], reminders: [] }, { only: ['look_up_addon', 'search_web'] })
      if (state.paused || !state.mayRead(job.author)) return null
      if (!action) return say(language, 'onlyLookups') // its own words would be a guess: it was given no tasks, notes or data
      return action.name === 'search_web' ? searchWeb({ ...p, language }, action.query, job.text) : ask({ phone: job.author, messages })
    }
    const answer = await work().catch((err) => {
      logger.error({ err, status: err.status }, `automatic answer: ${err.from ?? 'Addon or OpenAI'} request failed`)
      return say(language, 'noAnswer')
    })
    return answer && `🔄 ${job.text}\n\n${toWhatsApp(answer)}`
  }

  /** The text of a job that is made when it is due (jobs.js), or null when there is nothing to say. */
  async function compose(job) {
    const p = person(job.author)
    if (job.kind === 'nag') return say(p.language ?? languageOf(job.text), 'nag', job.text, job.nagged + 1 >= NAG_TIMES)
    if (job.kind === 'ask') return automatic(job, p)
    const open = await tasks.list(job.author)
    if (!open.length) return null
    p.language ??= languageOf(open.map((t) => t.text).join(' ')) // after a restart
    return `${say(p.language, 'morning')} ${await showTasks(job.author, p)}`
  }

  async function taskCommand(number, p, command, rest) {
    if (command === '/tasks') return showTasks(number, p, rest)
    if (command === '/task') {
      if (!rest) return 'Write it like this:\n/task friday: collect payment from Ravi'
      const match = /^([^\n]+?):(?!\d\d)\s*([\s\S]+)$/.exec(rest)
      const due = match && parseDay(match[1], now())
      return addTask(number, p, due ? match[2] : rest, due)
    }
    if (command === '/done') {
      const task = /^\d+$/.test(rest) ? p.listedTasks[rest - 1] : undefined
      if (!task) return 'Send /tasks first, then /done and the number of the line.'
      return (await tasks.remove(number, task._id)) ? say(p.language, 'taskDone', task.text) : 'That one is already done.'
    }
    if (/^off$/i.test(rest)) { // /summary
      await jobs.summary(number, null)
      return 'The daily summary is off. /summary 9 am switches it on again.'
    }
    const when = parseWhen(rest, now())
    if (!when) return 'Write it like this:\n/summary 8:30 am   or   /summary off'
    return (await jobs.summary(number, when.at)) ? `I will send what is pending ${showWhen({ at: when.at, repeat: 'day' })}.` : 'A daily summary is not possible on this number: WhatsApp only lets me write to people within 24 hours of their last message.'
  }

  async function question(number, p, text, attachment) {
    // It may have waited behind another question: check again before anything leaves for Addon.
    if (state.paused || !state.mayRead(number)) return
    let heard = '' // shown above the answer, so a misheard word is noticed
    const web = attachment === WEB
    if (web) attachment = undefined
    if (attachment) {
      const opened = await open(number, p, attachment)
      if (!opened || state.paused || !state.mayRead(number)) return
      ;({ text, heard = '' } = opened)
    }
    if (!web && (!attachment || attachment.file.kind === 'voice') && isDone(text.replace(/^\[Voice note.*?\] /, ''))) {
      const job = await jobs.nagging(number).catch((err) => { logger.error({ err }, 'reminders: MongoDB failed') })
      if (job && await jobs.finish(job).catch((err) => { logger.error({ err }, 'reminders: MongoDB failed') })) {
        return reply(number, say(p.language, 'taskDone', job.text))
      }
      if (p.draft && now() - p.draft.at <= DRAFT_MS && isYes(text)) return reply(number, say(p.language, 'notYet', p.draft.name))
    }
    if (now() - p.lastAt > HISTORY_MS) p.history = []
    if (hasSecret(text)) return reply(number, say(p.language, 'secret')) // before it goes to an AI, and not into the history
    const asked = { role: 'user', text }
    const messages = [...p.history, asked]
    let answer
    try {
      answer = web ? await searchWeb(p, text, text) : think ? await decide(number, p, messages, { file: attachment && attachment.file.kind !== 'voice', caption: attachment?.caption })
        : await ask({ phone: number, messages })
    } catch (err) {
      logger.error({ err, status: err.status }, `${err.from ?? 'Addon'} request failed${!err.from && ADDON_HELP[err.status] ? `: ${ADDON_HELP[err.status]}` : ''}`)
      if (err.from) return reply(number, say(p.language, 'noAnswer'))
      if (err.status === 422 || err.status === 409) return reply(number, 'Your number is not linked to exactly one Addon user. Ask an admin to check the phone number on your Addon profile.')
      return reply(number, ADDON_HELP[err.status]
        ? 'I am not set up correctly, so I cannot reach Addon. Tell an admin; trying again will not help.'
        : say(p.language, 'noAnswer'))
    }
    if (!answer || state.paused || !state.mayRead(number)) return
    if (p.wipe) {
      Object.assign(p, { history: [], wipe: false }) // forgotten: also from the conversation
      return reply(number, heard + answer)
    }
    // What a web page says is not kept: later turns can change tasks and notes, and must not take orders from a page.
    const kept = answer.startsWith('🌐') ? `${answer.split('\n')[0]} (searched the web and answered)` : answer.slice(0, 2000)
    p.history = [...messages, { role: 'assistant', text: kept }].slice(-HISTORY_MESSAGES)
    p.lastAt = now()
    return reply(number, heard + toWhatsApp(answer))
  }

  function enqueueQuestion(number, p, text, attachment) {
    if (text.length > MAX_TEXT) return reply(number, `That is too long for me. Keep it under ${MAX_TEXT} characters.`)
    if (p.waiting >= MAX_WAITING) return reply(number, 'I am still working on your earlier questions. One moment.')
    if (!within(p.questions, QUESTIONS_PER_HOUR, 3600_000)) return reply(number, 'That is a lot of questions for one hour. Try again later.')
    p.waiting++
    p.chain = p.chain.then(() => question(number, p, text, attachment))
      .catch((err) => logger.error({ err }, 'chat question failed'))
      .finally(() => { p.waiting-- })
    return p.chain
  }

  function route(number, text) {
    const p = person(number)
    const [, word, rest] = /^(\S+)\s*([\s\S]*)$/.exec(text)
    const command = word.toLowerCase()
    const allowed = within(p.times, PER_MINUTE, 60_000)
    p.language = languageOf(word.startsWith('/') ? rest : text) ?? p.language
    // A new /message always retires the older draft, also when the new one is refused below:
    // otherwise "send" would send something other than what its author just wrote.
    // "cancel" too, also while paused or over the limit: a dropped draft must never go out later.
    const had = p.draft
    if (command === '/message' || isCancel(text)) p.draft = null
    // Always obeyed, even over the rate limit; only the reply is limited.
    if (command === '/pause') {
      return state.pause().then((saved) => allowed && control(number, saved
        ? 'Paused. I send nothing until an admin replies /resume.'
        : 'Paused, but it could not be saved: a restart would switch sending on again. Send /pause again.'))
    }
    if (!allowed) return
    if (command === '/status') return control(number, `Sending is ${state.paused ? 'paused' : 'on'}. Blocked numbers: ${state.blockedCount()}.`)
    if (['/resume', '/block', '/unblock'].includes(command)) return adminCommand(number, command, rest)
    if (state.paused) return
    if (command === '/message') return text.length > MAX_TEXT ? reply(number, `Keep it under ${MAX_TEXT} characters.`) : draftMessage(number, p, text)
    const own = { '/task': taskCommand, '/tasks': taskCommand, '/done': taskCommand, '/summary': taskCommand, '/note': noteCommand, '/notes': noteCommand, '/forget': noteCommand }
    if (Object.hasOwn(own, command)) {
      return (text.length > MAX_TEXT ? Promise.resolve(`Keep it under ${MAX_TEXT} characters.`) : own[command](number, p, command, rest.trim()))
        .catch((err) => { logger.error({ err }, 'tasks or notes: MongoDB failed'); return say(p.language, 'noAnswer') }).then((answer) => reply(number, answer))
    }
    if (['/remind', '/nag', '/auto', '/list', '/delete'].includes(command)) {
      const work = ['/remind', '/nag', '/auto'].includes(command) ? (text.length > MAX_TEXT ? reply(number, `Keep it under ${MAX_TEXT} characters.`) : remind(number, p, text))
        : command === '/list' ? listJobs(number, p, rest) : deleteJob(number, p, rest.trim())
      return work.catch((err) => { logger.error({ err }, 'reminders: MongoDB failed'); return reply(number, 'I could not reach my reminders. Try again in a minute.') })
    }
    if (command === '/web' && rest.trim()) return enqueueQuestion(number, p, rest.trim(), WEB)
    if (isSend(text)) return approve(number, p)
    if (isCancel(text)) return reply(number, say(p.language, had ? 'dropped' : 'nothingToDrop'))
    if (p.draft && now() - p.draft.at <= DRAFT_MS && isYes(text) && !isDone(text)) return reply(number, say(p.language, 'notYet', p.draft.name))
    if (command.startsWith('/')) return reply(number, search ? HELP : HELP.replace(/\/web .*\n\n/, ''))
    return enqueueQuestion(number, p, text)
  }

  /** One incoming message. Returns a function that does the work, or undefined when there is none. */
  async function accept(m, pnForLid) {
    if (!isPrivate(m.key.remoteJid)) return
    // For a message the owner wrote: the chat it was written in. Only remoteJid says that; Baileys fills
    // remoteJidAlt with the sender, so on a chat with somebody else it holds the owner's own number.
    const own = self()
    const number = own?.lid && m.key.remoteJid === own.lid ? own.number
      : await senderNumber(m.key.fromMe ? { remoteJid: m.key.remoteJid } : m.key, pnForLid)
    if (m.key.fromMe && (!number || !isSelf(number))) return // the owner writing to somebody else
    if (!number) return void logger.warn('private message ignored: WhatsApp gave no phone number for the sender')
    // Before the text is looked at: blocked and unapproved chats are never read.
    if (!state.mayRead(number)) return
    // Could not be decrypted yet. The readable copy follows with the same id, so do not count this one as seen.
    if (!m.message) return void logger.warn('unreadable message; WhatsApp was asked to send it again')
    if (!firstTime(m.key.id)) return
    const { type, text } = extractText(m.message)
    if (m.key.fromMe && text?.startsWith(LABEL)) return
    const age = now() - Number(m.messageTimestamp) * 1000
    if (age > (/^\/pause\b/i.test(text ?? '') ? PAUSE_AGE_MS : MAX_AGE_MS)) return void logger.info('old message ignored (sent while the assistant was offline)')
    if (MEDIA.has(type)) {
      return () => {
        const p = person(number)
        if (/^\/message\b/i.test(text ?? '')) p.draft = null // as for a typed one: "send" must not send the older draft
        if (!within(p.times, PER_MINUTE, 60_000) || state.paused) return
        if (!media) return reply(number, say(p.language, 'textOnly'))
        const file = mediaIn(m.message)
        if (!file || file.problem) return reply(number, say(p.language, file?.problem ?? 'readable'))
        return enqueueQuestion(number, p, text ?? '', { message: m, file, caption: text })
      }
    }
    if (text) return () => route(number, text)
  }

  let intake = Promise.resolve()
  /**
   * For Baileys' messages.upsert. Messages are taken in order; answering does not hold up the next one.
   * Its `type` is not used: a message sent during a short reconnect comes as 'append', and still counts.
   */
  function onMessages({ messages }, pnForLid) {
    for (const m of messages) {
      intake = intake.then(() => accept(m, pnForLid)).then((work) => {
        Promise.resolve(work?.()).catch((err) => logger.error({ err }, 'chat message failed'))
      }).catch((err) => logger.error({ err }, 'could not read an incoming message'))
    }
    return intake
  }

  /** WhatsApp reported later that a message to a contact was not delivered: tell the person who sent it. */
  function undelivered(recipient, why) {
    const recent = (outgoing.get(recipient) ?? []).filter((s) => now() - s.at <= DRAFT_MS)
    outgoing.delete(recipient)
    // ponytail: with several senders it is not known whose it was; keep Meta's message ids if that ever matters
    const whose = recent.length > 1 ? ' (yours, or one a colleague sent at about the same time)' : ''
    return Promise.all(recent.map((s) => reply(s.author, `Not delivered to ${s.name}${whose}: ${why}`)))
  }

  /** For jobs.js. `from` { author, name }: who planned a message to a contact, told if WhatsApp reports later that it failed. */
  async function deliver(number, text, from) {
    const sent = await sender.send(number, text)
    if (from && sent === true) remember(number, from)
    return sent
  }

  return { onMessages, undelivered, deliver, compose, ready: whatsapp.ready }
}
