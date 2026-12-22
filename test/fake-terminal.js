// The chat assistant in this terminal, with a fake WhatsApp: `npm run chat:try` (scripts/chat-standalone.js).
// (Lives in test/ with the other fakes, so `node --test` also loads it; it defines no tests.)
import fs from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fakeModel } from './fake-model-memory.js'
import { createTasks } from '../backend/chat/tasks.js'
import { createNotes } from '../backend/chat/notes.js'

const FILES = {
  '.ogg': ['audioMessage', 'audio/ogg'], '.mp3': ['audioMessage', 'audio/mpeg'], '.m4a': ['audioMessage', 'audio/mp4'], '.wav': ['audioMessage', 'audio/wav'],
  '.jpg': ['imageMessage', 'image/jpeg'], '.jpeg': ['imageMessage', 'image/jpeg'], '.png': ['imageMessage', 'image/png'], '.webp': ['imageMessage', 'image/webp'],
  '.pdf': ['documentMessage', 'application/pdf'],
}

export async function terminal(addonApiUrl, addonApiKey, ai) {
  const { think, read, search } = ai ?? {}
  const [{ chatSettings }, { loadChatState }, { createAddon }, { createBot }, { createChatSender }, { createJobs }] = await Promise.all(
    ['chat/settings', 'chat/state', 'chat/addon', 'chat/bot', 'whatsapp/send', 'chat/jobs'].map((f) => import(`../backend/${f}.js`)))
  const people = { admin: '919800000001', staff: '919800000002', ravi: '919800000003', stranger: '919800000009' }
  const nameOf = (jid) => Object.keys(people).find((n) => jid.startsWith(people[n]))
  const settings = chatSettings({ chatAllowedNumbers: [people.admin, people.staff], chatAdminNumbers: [people.admin],
    chatContacts: [`Ravi:${people.ravi}`], addonApiUrl, addonApiKey, authDir: 'a', chatAuthDir: 'b' })
  const state = await loadChatState({ findById: () => ({ lean: async () => null }), updateOne: async () => {} }, settings)
  const logger = { info() {}, warn: () => {}, error: (o, msg) => console.log(`  [error] ${msg}`) }
  let shown = 0
  const sock = { ws: { isOpen: true }, sendMessage: async (jid, { text }) => { shown++; console.log(`\n  bot -> ${nameOf(jid)}:\n${text.replace(/^/gm, '    ')}\n`) } }
  // No 3-8 s delay and no 10-a-minute wait here: those protect a real number.
  let clock = 0
  const sender = createChatSender(state.mayReceive, { getSock: () => sock, logger, sleep: async (ms) => { clock += ms }, now: () => new Date(clock) })
  const jobs = createJobs({ ChatJob: fakeModel(), state, logger })
  const bot = createBot({ settings, state, sender, ask: createAddon(settings, { fetch }), jobs, tasks: createTasks({ ChatTask: fakeModel() }), notes: createNotes({ ChatNote: fakeModel() }), think, search, media: read && { read, download: async (m) => m.bytes }, logger })
  jobs.start(bot, 1000)

  console.log(`Chat assistant on sample data. No WhatsApp. ${ai ? 'Questions go to OpenAI.' : 'Answers by keyword, nothing leaves this computer.'}
Write as another person:  as staff | as admin | as ravi | as stranger     Stop: exit
Try: status of ORD-1001?   kitna dhaga bacha hai?   /remind 1 minute baad: chai   /message Ravi: Your order is ready   send   /pause   /resume${read ? '\nA file, as if sent on WhatsApp:  file C:\\folder\\photo.jpg what is this?   (.ogg .mp3 .m4a .wav .jpg .png .webp .pdf)' : ''}\n`)
  let who = 'staff'
  let id = 0
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  rl.setPrompt(`${who}> `)
  rl.prompt()
  for await (const line of rl) {
    const text = line.trim()
    const as = /^as (\w+)$/i.exec(text)?.[1].toLowerCase()
    if (/^exit$/i.test(text)) break
    if (as && people[as]) rl.setPrompt(`${who = as}> `)
    else if (text) {
      let message = { conversation: text }
      let bytes
      const file = /^file\s+(?:"([^"]+)"|(\S+))\s*(.*)$/i.exec(text)
      if (file) {
        const name = file[1] ?? file[2]
        const [type, mimetype] = FILES[path.extname(name).toLowerCase()] ?? ['documentMessage', 'application/octet-stream']
        bytes = await fs.readFile(name).catch(() => null)
        if (!bytes) { console.log(`  No such file: ${name}`); rl.prompt(); continue }
        message = { [type]: { mimetype, fileLength: bytes.length, caption: file[3] || undefined } }
      }
      const before = shown
      await bot.onMessages({ messages: [{ key: { id: `t${++id}`, remoteJid: `${people[who]}@s.whatsapp.net` }, message, bytes, messageTimestamp: Date.now() / 1000 }] }, async () => null)
      const patience = ai && /^(admin|staff)$/.test(who) ? 45_000 : 150 // let the answer print before the next prompt
      for (let t = 0; t < patience && (shown === before || t < 150); t += 50) await new Promise((r) => setTimeout(r, 50))
    }
    if (!rl.closed) rl.prompt()
  }
  process.exit(0)
}
