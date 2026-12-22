// A MongoDB collection in memory, with the calls chat/jobs.js and chat/tasks.js make.
export function fakeModel() {
  const docs = []
  let id = 0
  const hit = (d, q) => Object.entries(q).every(([k, v]) => (v?.$lte ? d[k] <= v.$lte : v?.$in ? v.$in.includes(d[k]) : v instanceof Date ? +d[k] === +v : (d[k] ?? null) === v))
  const copy = (d) => d && { ...d }
  return {
    docs,
    create: async (d) => { docs.push({ _id: `j${++id}`, ...d }) },
    countDocuments: async (q) => docs.filter((d) => hit(d, q)).length,
    find: (q) => {
      let found = docs.filter((d) => hit(d, q))
      const cursor = {
        sort: () => { found = found.sort((a, b) => a.at - b.at); return cursor },
        limit: (n) => { found = found.slice(0, n); return cursor },
        lean: async () => found.map(copy),
      }
      return cursor
    },
    deleteOne: async (q) => { const i = docs.findIndex((d) => hit(d, q)); if (i >= 0) docs.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 } },
    async updateOne(q, u, { upsert } = {}) {
      const d = docs.find((x) => hit(x, q))
      if (d) Object.assign(d, u.$set)
      else if (upsert) docs.push({ _id: `j${++id}`, ...q, ...u.$setOnInsert, ...u.$set })
      return { upsertedCount: !d && upsert ? 1 : 0 }
    },
    findOneAndUpdate: (q, u) => ({ lean: async () => { const d = docs.find((x) => hit(x, q)); if (d) Object.assign(d, u.$set); return copy(d) ?? null } }),
  }
}
