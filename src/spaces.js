import { MSC4332_COMMANDS, MSC4391_DESCRIPTION } from './constants.js'

const ENCRYPTION = { type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }
const DEFAULT_STATE_LEVEL = 50

export function serverOf(id) {
  return String(id).slice(String(id).indexOf(':') + 1)
}

export function childLevels(powerLevels, userId) {
  const levels = powerLevels ?? {}
  const needed = levels.events?.['m.space.child'] ?? levels.state_default ?? DEFAULT_STATE_LEVEL
  const own = levels.users?.[userId] ?? levels.users_default ?? 0
  return { needed, own }
}

export function commandStates(commands, sigil) {
  const text = (body) => ({ 'm.text': [{ body }] })
  const msc4332 = {
    sigil,
    commands: commands.map(([command, description, usage]) => ({
      syntax: usage ? `${command} {args}` : command,
      ...(usage ? { arguments: [{ type: 'string', description: text(usage), variadic: true }] } : {}),
      description: text(description),
    })),
  }
  const msc4391 = Object.fromEntries(commands.map(([command, description, usage]) => [command, {
    command,
    description: text(description),
    parameters: usage ? [{ key: 'args', schema: { schema_type: 'primitive', type: 'string' }, description: text(usage), optional: true }] : [],
  }]))
  return { msc4332, msc4391 }
}

export function createSpaces({ requireMatrix, getStore, setting, notice, commands, sigil, helpText, info, warn }) {
  const claims = new Map()

  function oneAtATime(userId, task) {
    const run = (claims.get(userId) ?? Promise.resolve()).then(task)
    const settled = run.catch(() => {})
    claims.set(userId, settled)
    void settled.then(() => { if (claims.get(userId) === settled) claims.delete(userId) })
    return run
  }

  async function names() {
    const matrix = requireMatrix()
    const display = String(setting('displayName', '')).trim() || await matrix.displayName()
    return { space: String(setting('spaceName', '')).trim() || display, lobby: display }
  }

  async function sharePower(roomId, userId) {
    const matrix = requireMatrix()
    const current = await matrix.getState(roomId, 'm.room.power_levels') ?? {}
    if (current.users?.[userId] === 100) return
    await matrix.sendState(roomId, 'm.room.power_levels', '', { ...current, users: { ...(current.users ?? {}), [userId]: 100 } })
  }

  async function publishCommands(roomId) {
    const matrix = requireMatrix()
    const { msc4332, msc4391 } = commandStates(commands, sigil)
    try {
      await matrix.sendState(roomId, MSC4332_COMMANDS, matrix.userId, msc4332)
      for (const [command, content] of Object.entries(msc4391)) await matrix.sendState(roomId, MSC4391_DESCRIPTION, command, content)
    } catch (error) {
      warn(`command list not published in ${roomId}: ${error?.message ?? error}`)
    }
  }

  async function linkRoom(spaceId, roomId) {
    const matrix = requireMatrix()
    const via = [serverOf(matrix.userId)]
    await matrix.sendState(spaceId, 'm.space.child', roomId, { via, suggested: true })
    await matrix.sendState(roomId, 'm.space.parent', spaceId, { via, canonical: true }).catch(() => {})
  }

  async function createRoom(userId, name) {
    const matrix = requireMatrix()
    const spaceId = await ensureSpace(userId)
    const roomId = await matrix.createRoom({
      name,
      preset: 'private_chat',
      visibility: 'private',
      invite: [userId],
      initial_state: [ENCRYPTION, { type: 'm.space.parent', state_key: spaceId, content: { via: [serverOf(matrix.userId)], canonical: true } }],
    })
    await sharePower(roomId, userId)
    await matrix.sendState(spaceId, 'm.space.child', roomId, { via: [serverOf(matrix.userId)], suggested: true })
    await getStore().describeRoom(roomId, { owner: userId, spaceId })
    await publishCommands(roomId)
    info(`made room ${roomId} in ${userId}'s Space`)
    return roomId
  }

  async function ensureSpace(userId, { lobbyId } = {}) {
    const store = getStore()
    const known = store.person(userId)?.spaces?.at(-1)
    if (known !== undefined) return known
    const matrix = requireMatrix()
    const { space, lobby } = await names()
    const spaceId = await matrix.createRoom({
      name: space,
      preset: 'private_chat',
      visibility: 'private',
      invite: [userId],
      creation_content: { type: 'm.space' },
      power_level_content_override: { events_default: 100 },
    })
    await sharePower(spaceId, userId)
    await store.addSpace(userId, spaceId)
    info(`made a Space for ${userId}`)
    if (lobbyId !== undefined) {
      await linkRoom(spaceId, lobbyId)
      await store.describeRoom(lobbyId, { owner: userId, spaceId })
      await store.describePerson(userId, { lobbyId })
      await greet(lobbyId)
    } else {
      const roomId = await createRoom(userId, lobby)
      await store.describePerson(userId, { lobbyId: roomId })
      await greet(roomId)
    }
    return spaceId
  }

  async function greet(roomId) {
    const [eventId] = await notice(roomId, helpText())
    try {
      await requireMatrix().sendState(roomId, 'm.room.pinned_events', '', { pinned: [eventId] })
    } catch (error) {
      warn(`help not pinned in ${roomId}: ${error?.message ?? error}`)
    }
  }

  async function adoptSpace(userId, spaceId) {
    const matrix = requireMatrix()
    const store = getStore()
    const existing = store.ownerOfSpace(spaceId)
    if (existing !== undefined && existing !== userId) {
      warn(`did not adopt ${spaceId} for ${userId}: it belongs to ${existing}`)
      return false
    }
    const state = await matrix.roomState(spaceId)
    const create = state.find((event) => event?.type === 'm.room.create' && event.state_key === '')
    const levels = state.find((event) => event?.type === 'm.room.power_levels' && event.state_key === '')?.content
    const inviterPower = levels?.users?.[userId] ?? levels?.users_default ?? 0
    if (create?.sender !== userId && inviterPower < 100) {
      warn(`did not adopt ${spaceId} for ${userId}: they do not administer it`)
      if (existing === undefined) await matrix.leave(spaceId).catch(() => {})
      return false
    }
    const { needed, own } = childLevels(levels, matrix.userId)
    if (own < needed) {
      const lobbyId = store.person(userId)?.lobbyId
      const text = `I joined your Space, but I can only add rooms to it with power level ${needed} (I have ${own}). Please give me power level ${needed} there.`
      if (lobbyId !== undefined) await notice(lobbyId, text)
      else await notice(spaceId, text)
      await store.describePerson(userId, { waitingSpace: spaceId })
      return false
    }
    await store.addSpace(userId, spaceId)
    info(`adopted ${userId}'s Space ${spaceId}`)
    for (const event of state) {
      if (event?.type === 'm.space.child') await onChild(spaceId, event)
    }
    if (store.person(userId)?.lobbyId === undefined) {
      const roomId = await createRoom(userId, (await names()).lobby)
      await store.describePerson(userId, { lobbyId: roomId })
      await greet(roomId)
    }
    return true
  }

  async function onChild(spaceId, event) {
    const store = getStore()
    const owner = store.ownerOfSpace(spaceId)
    const roomId = event.state_key
    if (owner === undefined || event.sender !== owner || typeof roomId !== 'string' || roomId.length === 0) return
    const via = Array.isArray(event.content?.via) ? event.content.via : []
    if (via.length === 0 || store.room(roomId)?.owner !== undefined) return
    try {
      await requireMatrix().join(roomId, via)
    } catch (error) {
      const lobbyId = store.person(owner)?.lobbyId
      warn(`could not join ${roomId} from ${owner}'s Space: ${error?.message ?? error}`)
      if (lobbyId !== undefined && lobbyId !== roomId) await notice(lobbyId, 'A new room in your Space is invite-only, so I could not join it. Invite me there and it gets its own session.')
      return
    }
    await store.describeRoom(roomId, { owner, spaceId })
    await publishCommands(roomId)
  }

  async function onJoinedByInvite(roomId, userId) {
    const matrix = requireMatrix()
    const store = getStore()
    const create = await matrix.getState(roomId, 'm.room.create')
    if (create?.type === 'm.space') {
      await adoptSpace(userId, roomId)
      return
    }
    if (store.room(roomId)?.owner !== undefined) return
    const firstContact = store.person(userId)?.spaces === undefined || store.person(userId).spaces.length === 0
    if (firstContact) {
      await ensureSpace(userId, { lobbyId: roomId })
    } else {
      const spaceId = await ensureSpace(userId)
      await linkRoom(spaceId, roomId).catch((error) => warn(`room ${roomId} not added to the Space: ${error?.message ?? error}`))
      await store.describeRoom(roomId, { owner: userId, spaceId })
    }
    await publishCommands(roomId)
  }

  return {
    ensureSpace,
    createRoom,
    adoptSpace: (userId, spaceId) => oneAtATime(userId, () => adoptSpace(userId, spaceId)),
    onChild,
    onJoinedByInvite: (roomId, userId) => oneAtATime(userId, () => onJoinedByInvite(roomId, userId)),
    publishCommands,
  }
}
