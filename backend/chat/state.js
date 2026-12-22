/**
 * Pause and block switches. In memory for the checks, in MongoDB so they survive a restart.
 * They fail towards silence: pausing and blocking apply at once even if saving fails;
 * resuming and unblocking apply only after they are saved.
 */
export async function loadChatState(ChatState, { allowed, contacts }) {
  const saved = await ChatState.findById('chat').lean()
  let paused = saved?.paused ?? false
  const blocked = new Set(saved?.blocked ?? [])
  const known = new Set([...allowed, ...[...contacts.values()].map((c) => c.number)])

  // Saves run one at a time, in the order they were asked for.
  let writes = Promise.resolve()
  function save(update) {
    const p = writes.then(() => ChatState.updateOne({ _id: 'chat' }, update, { upsert: true }))
    writes = p.catch(() => {})
    return p.then(() => true, () => false)
  }
  // Counts pauses and blocks per switch, so a slower resume or unblock never overrides a later one.
  const turns = new Map()
  const bump = (key) => turns.set(key, (turns.get(key) ?? 0) + 1)

  return {
    get paused() { return paused },
    blockedCount: () => blocked.size,
    isKnown: (number) => known.has(number),
    isBlocked: (number) => blocked.has(number),
    mayRead: (number) => allowed.has(number) && !blocked.has(number),
    /** While paused only replies to /pause, /status and the admin commands (control) go out, and only to staff. */
    mayReceive: (number, { control = false } = {}) =>
      known.has(number) && !blocked.has(number) && (!paused || (control && allowed.has(number))),

    /** Each returns true when the change is saved. */
    pause() {
      bump('pause')
      paused = true
      return save({ $set: { paused: true } })
    },
    async resume() {
      const turn = turns.get('pause')
      if (!(await save({ $set: { paused: false } }))) return false
      if (turns.get('pause') === turn) paused = false
      return !paused
    },
    block(number) {
      bump(number)
      blocked.add(number)
      return save({ $addToSet: { blocked: number } })
    },
    async unblock(number) {
      const turn = turns.get(number)
      if (!(await save({ $pull: { blocked: number } }))) return false
      if (turns.get(number) === turn) blocked.delete(number)
      return !blocked.has(number)
    },
  }
}
