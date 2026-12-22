import mongoose from 'mongoose'

const rawMessageSchema = new mongoose.Schema(
  {
    messageId: { type: String, required: true },
    groupId: { type: String, required: true },
    groupName: String,
    sender: String,
    text: { type: String, required: true },
    timestamp: { type: Date, required: true, index: true },
    // Set when the booking pipeline has decided on the message; null rows are re-fed after a restart.
    processedAt: { type: Date, default: null },
  },
  { collection: 'raw_messages', timestamps: { createdAt: true, updatedAt: false } },
)
// WhatsApp can deliver the same message twice (reconnects); this makes inserts idempotent.
rawMessageSchema.index({ groupId: 1, messageId: 1 }, { unique: true })
rawMessageSchema.index({ processedAt: 1, timestamp: 1 }) // the unprocessed re-feed at start/reconnect

export const RawMessage = mongoose.model('RawMessage', rawMessageSchema)

// Exactly one admin: the fixed _id 'admin' makes a second document impossible.
const adminSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'admin' },
    username: { type: String, required: true },
    passwordHash: { type: String, required: true },
  },
  { collection: 'admins', timestamps: true },
)

export const Admin = mongoose.model('Admin', adminSchema)

const bookingSchema = new mongoose.Schema(
  {
    source: { type: String, required: true },
    rawText: { type: String, required: true },
    pickup: String,
    drop: String,
    pickupNorm: String,
    dropNorm: String,
    tripDateTime: { type: Date, default: null },
    carType: { type: String, default: null },
    fare: { type: Number, default: null },
    contact: { type: String, default: null },
    receivedAt: { type: Date, required: true },
    confidence: { type: Number, min: 0, max: 1 },
    rawMessageId: { type: mongoose.Schema.Types.ObjectId, ref: 'RawMessage', default: null },
    status: { type: String, enum: ['confirmed', 'review', 'rejected'], required: true },
    decidedBy: { type: String, enum: ['rules', 'llm', 'admin'], required: true },
    decidedAt: { type: Date, default: Date.now },
    otherSources: [{ _id: false, source: String, rawMessageId: mongoose.Schema.Types.ObjectId, receivedAt: Date }],
    outputsSentAt: { type: Date, default: null }, // claim time: outputs are started once per booking
    // Per output: when it was delivered, or when retrying was given up (jobs/outbox.js).
    delivered: { telegram: { type: Date, default: null }, sheets: { type: Date, default: null }, whatsappSend: { type: Date, default: null } },
    givenUp: { telegram: { type: Date, default: null }, sheets: { type: Date, default: null }, whatsappSend: { type: Date, default: null } },
    outputAttempts: { type: Number, default: 0 },
    lastAttemptAt: { type: Date, default: null },
    // Outputs enabled when the booking was claimed: the only ones it is ever sent to.
    wanted: { type: [String], default: undefined },
    // Write-ahead marker per output, set before a send and cleared with its result: set without a
    // delivery = unknown outcome, so the next copy is labelled as a possible repeat.
    sending: { telegram: { type: Date, default: null }, sheets: { type: Date, default: null }, whatsappSend: { type: Date, default: null } },
  },
  { collection: 'bookings' },
)
bookingSchema.index({ status: 1, receivedAt: -1 })
bookingSchema.index({ contact: 1, receivedAt: -1 })
// /api/raw looks up the booking status of each page of raw messages.
bookingSchema.index({ rawMessageId: 1 })
// ...and of messages folded in as duplicates (also checked by the unprocessed re-feed).
bookingSchema.index({ 'otherSources.rawMessageId': 1 })

bookingSchema.index({ status: 1, outputsSentAt: 1 }) // the outbox retry query

export const Booking = mongoose.model('Booking', bookingSchema)

// POST /ingest idempotency: one row per (source, clientMessageId), removed by MongoDB after 7 days.
const ingestKeySchema = new mongoose.Schema(
  {
    source: { type: String, required: true },
    clientMessageId: { type: String, required: true },
    result: { type: Object, default: null }, // the /ingest answer; null while being processed
    createdAt: { type: Date, default: Date.now, expires: '7d' },
  },
  { collection: 'ingest_keys' },
)
ingestKeySchema.index({ source: 1, clientMessageId: 1 }, { unique: true })

export const IngestKey = mongoose.model('IngestKey', ingestKeySchema)

// The chat assistant's switches. One document, so a pause or a block survives a restart.
const chatStateSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'chat' },
    paused: { type: Boolean, default: false },
    blocked: { type: [String], default: [] }, // numbers, digits with country code
  },
  { collection: 'chat_state', timestamps: true },
)

export const ChatState = mongoose.model('ChatState', chatStateSchema)

// Reminders and planned messages of the chat assistant (chat/jobs.js). Removed once done.
const chatJobSchema = new mongoose.Schema(
  {
    author: { type: String, required: true }, // number of the person who asked for it
    to: { type: String, default: null }, // contact number; null = a reminder to the author
    name: { type: String, default: null },
    text: { type: String, required: true },
    at: { type: Date, required: true },
    repeat: { type: String, enum: [null, 'day', 'week'], default: null },
    status: { type: String, enum: ['waiting', 'sending', 'off'], required: true },
    notice: { type: Boolean, default: false }, // what became of a planned message; not shown in /list
    kind: { type: String, enum: [null, 'summary', 'nag', 'ask'], default: null }, // its text is made when it is due; 'ask': `text` is a question
    // kind 'nag', a reminder repeated until it is done: when it was due (null = not started yet), and how often it was sent since.
    base: { type: Date, default: null },
    nagged: { type: Number, default: 0 },
  },
  { collection: 'chat_jobs' },
)
chatJobSchema.index({ status: 1, at: 1 })
chatJobSchema.index({ author: 1 })
chatJobSchema.index({ author: 1, kind: 1 }, { unique: true, partialFilterExpression: { kind: 'summary' } })

export const ChatJob = mongoose.model('ChatJob', chatJobSchema)

// Open tasks of the chat assistant's users (chat/tasks.js). Removed once done.
const chatTaskSchema = new mongoose.Schema(
  {
    author: { type: String, required: true, index: true },
    text: { type: String, required: true },
    due: { type: Date, default: null },
    dayOnly: { type: Boolean, default: false }, // a day, not a time
    createdAt: { type: Date, required: true },
  },
  { collection: 'chat_tasks' },
)

export const ChatTask = mongoose.model('ChatTask', chatTaskSchema)

// What the chat assistant's users asked it to remember (chat/notes.js).
const chatNoteSchema = new mongoose.Schema(
  { author: { type: String, required: true, index: true }, text: { type: String, required: true }, createdAt: { type: Date, required: true } },
  { collection: 'chat_notes' },
)

export const ChatNote = mongoose.model('ChatNote', chatNoteSchema)
