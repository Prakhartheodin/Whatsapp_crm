// The chat assistant WITHOUT Addon, on the made-up data below. With OPENAI_API_KEY in .env an AI answers from
// that data (questions then go to OpenAI); without it, a keyword search does.
//   npm run chat:try          in this terminal, no WhatsApp, no MongoDB, no .env needed
//   npm run chat:standalone   on real WhatsApp, linked device (needs MONGODB_URI and the CHAT_* lines of .env; ADDON_* are not used)
//   npm run chat:official:sample   the same on the official Business API (also needs the WA_CLOUD_* lines)
import http from 'node:http'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { createBrain, createSampleAi } from '../backend/chat/ai.js'
import { createSearch } from '../backend/chat/web.js'
import { createReader } from '../backend/chat/media.js'

const ORDERS = {
  'ORD-1001': 'In progress. 1,200 pairs ordered: knitting 1,200 done, linking 800 done, 400 pending.',
  'ORD-1002': 'Completed. 600 pairs packed.',
  'ORD-1003': 'Not started. 2,000 pairs, waiting for black cotton yarn.',
}
const YARN = { black: '40 kg', white: '310 kg', red: '85 kg' }
const WAREHOUSE = { 'ankle socks': '4,500 pairs', 'school socks': '900 pairs' }
const list = (o) => Object.entries(o).map(([k, v]) => `**${k}**: ${v}`).join('\n')

const LABEL = '\n\n(Sample data, not from Addon)'
const FACTS = `Production orders\n${list(ORDERS)}\n\nYarn stock\n${list(YARN)}\n\nWarehouse stock\n${list(WAREHOUSE)}`

/** Sample answer to one question, by keyword. Every answer says it is sample data, so nobody acts on it. */
export function sampleAnswer(question) {
  const q = question.toLowerCase()
  const id = /\bord[\s-]*(\d+)\b/.exec(q)
  const pick = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => q.includes(k)))
  const some = (o) => list(Object.keys(pick(o)).length ? pick(o) : o)
  let answer = 'I can answer about production orders, yarn stock and warehouse stock.'
  if (id) answer = ORDERS[`ORD-${id[1]}`] ? `**ORD-${id[1]}**: ${ORDERS[`ORD-${id[1]}`]}` : `I found no order ORD-${id[1]}.`
  else if (/yarn|cotton|dhaga/.test(q)) answer = `## Yarn stock\n${some(YARN)}`
  else if (/warehouse|socks|stock|maal/.test(q)) answer = `## Warehouse stock\n${some(WAREHOUSE)}`
  else if (/order/.test(q)) answer = `## Production orders\n${list(ORDERS)}`
  return answer + LABEL
}

/** Stands in for the Addon backend's POST /v1/ai/whatsapp, on this machine only. */
function startSampleAddon(key, ai) {
  const server = http.createServer(async (req, res) => {
    const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    if (req.method !== 'POST' || req.url !== '/v1/ai/whatsapp') return send(404, {})
    if (req.headers['x-api-key'] !== key) return send(401, {})
    try {
      let body = ''
      for await (const chunk of req) body += chunk
      const { messages } = JSON.parse(body)
      if (!ai) return send(200, { answer: sampleAnswer(messages.at(-1).text) })
      send(200, { answer: (await ai(messages)) + LABEL })
    } catch (err) {
      const why = { 401: 'the OPENAI_API_KEY is wrong', 404: 'the model is not available to this key', 429: 'no credit left, or too many requests' }[err.status]
      console.error(`No answer: ${err.message}${why ? ` (${why})` : ''}`)
      send(502, {})
    }
  })
  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))
  })
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await import('dotenv/config')
  const { OPENAI_API_KEY, OPENAI_MODEL } = process.env
  const ai = OPENAI_API_KEY ? createSampleAi({ key: OPENAI_API_KEY, model: OPENAI_MODEL || undefined, facts: FACTS }, { fetch }) : null
  const key = randomBytes(32).toString('hex')
  const url = await startSampleAddon(key, ai)
  if (process.argv.includes('--terminal')) await (await import('../test/fake-terminal.js')).terminal(url, key, ai && {
    think: createBrain({ key: OPENAI_API_KEY, model: OPENAI_MODEL || undefined }, { fetch }),
    search: createSearch({ key: OPENAI_API_KEY, model: OPENAI_MODEL || undefined }, { fetch }),
    read: createReader({ key: OPENAI_API_KEY, model: OPENAI_MODEL || undefined }, { fetch }),
  })
  else {
    // Set before config.js loads .env, which does not override them.
    Object.assign(process.env, { ADDON_API_URL: url, ADDON_API_KEY: key })
    console.log('Chat assistant on SAMPLE DATA, not connected to Addon.', ai ? 'Answers by OpenAI.' : 'No OPENAI_API_KEY: answers by keyword.')
    await import(`../backend/chat/${process.argv.includes('--official') ? 'official' : 'index'}.js`)
  }
}
