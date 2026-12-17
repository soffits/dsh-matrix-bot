import { randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { dataDir } from './constants.js'

const SENT_LIMIT = 500
const PENDING_LIMIT = 50
const MAPS = ['rooms', 'people', 'pending', 'picks', 'reactions', 'sessions']

function emptyState() {
  return { version: 1, ...Object.fromEntries(MAPS.map((key) => [key, {}])), sent: [] }
}

async function readJson(path) {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8'))
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

export async function openState(path = join(dataDir(), 'state.json')) {
  const loaded = await readJson(path)
  const state = { ...emptyState(), ...(loaded ?? {}) }
  for (const key of MAPS) {
    if (state[key] === null || typeof state[key] !== 'object' || Array.isArray(state[key])) state[key] = {}
  }
  for (const [roomId, record] of Object.entries(state.rooms)) {
    if (typeof record?.sessionId !== 'string' || typeof record.owner !== 'string') continue
    if (state.sessions[record.sessionId] === undefined) state.sessions[record.sessionId] = { owner: record.owner, cwd: record.cwd }
  }
  if (!Array.isArray(state.sent)) state.sent = []
  let writing = Promise.resolve()

  const store = {
    path,
    get data() {
      return state
    },
    save() {
      writing = writing.catch(() => {}).then(async () => {
        const dir = dirname(path)
        await mkdir(dir, { recursive: true, mode: 0o700 })
        if (dir === dataDir()) await chmod(dir, 0o700)
        const temporary = `${path}.${randomUUID()}.tmp`
        await writeFile(temporary, JSON.stringify(state, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
        await rename(temporary, path)
      })
      return writing
    },

    person(userId) {
      return state.people[userId]
    },
    ownerOfSpace(spaceId) {
      for (const [userId, record] of Object.entries(state.people)) {
        if (record?.spaces?.includes(spaceId)) return userId
      }
      return undefined
    },
    async addSpace(userId, spaceId, fields = {}) {
      const record = state.people[userId] ?? { spaces: [] }
      record.spaces = [...(record.spaces ?? []).filter((id) => id !== spaceId), spaceId]
      state.people[userId] = { ...record, ...fields }
      await store.save()
    },
    async describePerson(userId, fields) {
      state.people[userId] = { spaces: [], ...(state.people[userId] ?? {}), ...fields }
      await store.save()
    },

    room(roomId) {
      return state.rooms[roomId]
    },
    roomOfSession(sessionId) {
      if (typeof sessionId !== 'string') return undefined
      for (const [roomId, record] of Object.entries(state.rooms)) {
        if (record?.sessionId === sessionId) return roomId
      }
      return undefined
    },
    sessionOwner(sessionId) {
      if (typeof sessionId !== 'string') return undefined
      const record = state.sessions[sessionId]
      if (typeof record?.owner === 'string') return record.owner
      for (const entry of Object.values(state.rooms)) {
        if (entry?.sessionId === sessionId && typeof entry.owner === 'string') return entry.owner
      }
      return undefined
    },
    workspaceOwners(path) {
      const owners = new Set()
      for (const record of Object.values(state.sessions)) {
        if (record?.cwd === path && typeof record.owner === 'string') owners.add(record.owner)
      }
      for (const record of Object.values(state.rooms)) {
        if (record?.cwd === path && typeof record.owner === 'string') owners.add(record.owner)
      }
      return [...owners]
    },
    async bind(roomId, record) {
      const owner = state.rooms[roomId]?.owner
      const sessionId = record.sessionId
      if (typeof sessionId === 'string' && typeof owner === 'string') {
        const known = state.sessions[sessionId]
        if (typeof known?.owner === 'string' && known.owner !== owner) throw new Error('That session belongs to another person.')
        for (const [other, entry] of Object.entries(state.rooms)) {
          if (other !== roomId && entry?.sessionId === sessionId && typeof entry.owner === 'string' && entry.owner !== owner) {
            throw new Error('That session belongs to another person.')
          }
        }
      }
      for (const [other, entry] of Object.entries(state.rooms)) {
        if (other !== roomId && entry?.sessionId === sessionId) delete entry.sessionId
      }
      state.rooms[roomId] = { ...(state.rooms[roomId] ?? {}), ...record, updatedAt: Date.now() }
      if (typeof sessionId === 'string' && typeof owner === 'string') {
        const known = state.sessions[sessionId] ?? {}
        state.sessions[sessionId] = { ...known, owner, ...(typeof record.cwd === 'string' ? { cwd: record.cwd } : {}) }
      }
      await store.save()
    },
    async describeRoom(roomId, fields) {
      const record = state.rooms[roomId] ?? {}
      if (Object.entries(fields).every(([key, value]) => record[key] === value)) return false
      state.rooms[roomId] = { ...record, ...fields }
      await store.save()
      return true
    },
    async release(roomId) {
      const record = state.rooms[roomId]
      if (record === undefined) return undefined
      const previous = record.sessionId
      delete record.sessionId
      await store.save()
      return previous
    },
    async forget(roomId) {
      delete state.rooms[roomId]
      await store.save()
    },

    async notePending(entry) {
      const known = state.pending[entry.userId]
      state.pending[entry.userId] = { ...entry, firstSeen: known?.firstSeen ?? Date.now(), lastSeen: Date.now(), count: (known?.count ?? 0) + 1 }
      const keys = Object.keys(state.pending)
      if (keys.length > PENDING_LIMIT) {
        keys.sort((left, right) => state.pending[left].lastSeen - state.pending[right].lastSeen)
        for (const key of keys.slice(0, keys.length - PENDING_LIMIT)) delete state.pending[key]
      }
      await store.save()
      return known === undefined
    },
    async clearPending(userIds) {
      let changed = false
      for (const userId of userIds) {
        if (state.pending[userId] === undefined) continue
        delete state.pending[userId]
        changed = true
      }
      if (changed) await store.save()
    },

    async noteSent(record) {
      state.sent.push({ ...record, at: Date.now() })
      if (state.sent.length > SENT_LIMIT) state.sent.splice(0, state.sent.length - SENT_LIMIT)
      await store.save()
    },
    sentRecord(eventId) {
      for (let index = state.sent.length - 1; index >= 0; index -= 1) {
        if (state.sent[index].eventIds?.includes(eventId)) return state.sent[index]
      }
      return undefined
    },

    reactions() {
      return { ...state.reactions }
    },
    async noteReaction(eventId, entry) {
      state.reactions[eventId] = entry
      await store.save()
    },
    async dropReactions(eventIds) {
      for (const eventId of eventIds) delete state.reactions[eventId]
      await store.save()
    },
  }
  return store
}
