// What both ways of running the chat assistant share: its settings, MongoDB and the pause/block switches.
import mongoose from 'mongoose'
import { config } from '../config.js'
import { logger } from '../logger.js'
import { ChatJob, ChatNote, ChatState, ChatTask } from '../models.js'
import { chatSettings } from './settings.js'
import { loadChatState } from './state.js'
import { createAddon } from './addon.js'
import { createJobs } from './jobs.js'
import { createReader } from './media.js'
import { createBrain } from './ai.js'
import { createSearch } from './web.js'
import { createTasks } from './tasks.js'
import { createNotes } from './notes.js'

export function fatal(message) {
  logger.fatal(message)
  process.exit(1)
}

/** jobsOptions: see createJobs. The caller starts the jobs once it can send. */
export async function chatSetup(jobsOptions) {
  let settings
  try {
    settings = chatSettings(config)
  } catch (err) {
    fatal(`${err.message}. See .env.example.`)
  }
  if (!config.mongoUri) fatal('MONGODB_URI is not set. Copy .env.example to .env and fill it in.')
  try {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 5000 })
    // never start without knowing what is paused or blocked
    const state = await loadChatState(ChatState, settings)
    // With a key the assistant understands requests itself and reads voice notes, photos and PDFs. Without one,
    // every question goes straight to Addon and the rest needs the / commands.
    const openai = config.openaiApiKey && { key: config.openaiApiKey, model: config.openaiModel || undefined }
    const read = openai ? createReader(openai, { fetch }) : null
    const think = openai ? createBrain(openai, { fetch }) : null
    const search = openai ? createSearch(openai, { fetch }) : null
    return { settings, state, read, think, search, tasks: createTasks({ ChatTask }), notes: createNotes({ ChatNote }), ask: createAddon(settings, { fetch }), jobs: createJobs({ ChatJob, state, logger, ...jobsOptions }) }
  } catch (err) {
    fatal(`MongoDB is unreachable (${err.name}). Check MONGODB_URI and that MongoDB is running.`)
  }
}
