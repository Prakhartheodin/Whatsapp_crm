// What a person asked the assistant to remember, kept in MongoDB until they say forget. Private to that person.
const MAX_PER_PERSON = 100 // all of them go into every prompt, so this also bounds the cost
export const MAX_NOTE = 300

export function createNotes({ ChatNote, now = Date.now }) {
  return {
    /** Oldest first, so the numbers stay the same when one is added. */
    list: async (author) => (await ChatNote.find({ author }).lean()).sort((a, b) => a.createdAt - b.createdAt),
    /** -> false when the list is full. Throws when MongoDB fails. */
    async add(author, text) {
      if ((await ChatNote.countDocuments({ author })) >= MAX_PER_PERSON) return false
      await ChatNote.create({ author, text, createdAt: new Date(now()) })
      return true
    },
    change: (author, id, text) => ChatNote.updateOne({ _id: id, author }, { $set: { text } }),
    /** Only the author's own. -> true when it was still there. */
    remove: async (author, id) => (await ChatNote.deleteOne({ _id: id, author })).deletedCount === 1,
  }
}
