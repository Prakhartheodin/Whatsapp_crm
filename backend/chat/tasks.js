// What a person still has to do or is waiting for, kept in MongoDB. Private to that person.
const MAX_PER_PERSON = 100

export function createTasks({ ChatTask, now = Date.now }) {
  /** Open tasks, the most urgent first; those without a day come last, oldest first. */
  async function list(author) {
    const found = await ChatTask.find({ author }).lean()
    return found.sort((a, b) => (a.due ? +a.due : Infinity) - (b.due ? +b.due : Infinity) || a.createdAt - b.createdAt || 0)
  }
  return {
    list,
    /** due: { at: ms, dayOnly } or null. -> false when the list is full. Throws when MongoDB fails. */
    async add(author, text, due) {
      if ((await ChatTask.countDocuments({ author })) >= MAX_PER_PERSON) return false
      await ChatTask.create({ author, text, due: due ? new Date(due.at) : null, dayOnly: due?.dayOnly ?? false, createdAt: new Date(now()) })
      return true
    },
    /** Changes a task; due undefined leaves the day as it is. */
    change: (author, id, text, due) => ChatTask.updateOne({ _id: id, author }, { $set: { text, ...(due && { due: new Date(due.at), dayOnly: due.dayOnly }) } }),
    /** Only the author's own. -> true when it was still there. */
    remove: async (author, id) => (await ChatTask.deleteOne({ _id: id, author })).deletedCount === 1,
  }
}
