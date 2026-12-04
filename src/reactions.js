import { REQUEST_PREFIX, STEER_REACTION, WORKING_REACTION } from './constants.js'
import { inInbox } from '@soffits/dsh-plugin-sdk/channel'

export function createReactions({ ctx, getStore, outbound, isRunning, reportError }) {
  const tracked = new Map()
  let loaded = false

  function load() {
    if (loaded) return
    const store = getStore()
    if (store === undefined) return
    loaded = true
    for (const [eventId, entry] of Object.entries(store.reactions())) {
      if (!tracked.has(eventId)) tracked.set(eventId, { roomId: entry.roomId, reactionId: entry.reactionId, admitted: true, turn: undefined })
    }
  }

  function agentOf(roomId) {
    const sessionId = getStore()?.room(roomId)?.sessionId
    return typeof sessionId === 'string' ? ctx.get('agents')?.get(sessionId) : undefined
  }

  function emojiFor(running, steer) {
    return running && steer ? STEER_REACTION : WORKING_REACTION
  }

  async function mark(roomId, eventId, emoji) {
    load()
    if (!isRunning()) return
    const entry = { roomId, reactionId: undefined, admitted: false, turn: undefined }
    tracked.set(eventId, entry)
    try {
      entry.reactionId = await outbound.react(roomId, eventId, emoji)
      await getStore()?.noteReaction(eventId, { roomId, reactionId: entry.reactionId })
    } catch (error) {
      reportError(`reaction on ${eventId}`, error)
    }
  }

  function admitted(eventId) {
    const entry = tracked.get(eventId)
    if (entry !== undefined) entry.admitted = true
  }

  function attach(eventId, turn) {
    const entry = tracked.get(eventId)
    if (entry !== undefined) entry.turn = turn
  }

  async function release(eventIds) {
    if (eventIds.length === 0 || !isRunning()) return
    const entries = eventIds.map((eventId) => tracked.get(eventId)).filter((entry) => entry?.reactionId !== undefined)
    for (const eventId of eventIds) tracked.delete(eventId)
    await getStore()?.dropReactions(eventIds)
    for (const entry of entries) {
      await outbound.redact(entry.roomId, entry.reactionId).catch((error) => reportError(`reaction ${entry.reactionId}`, error))
    }
  }

  function dropped(roomId, { ignoreTurn = false } = {}) {
    const agent = agentOf(roomId)
    return [...tracked].filter(([eventId, entry]) => entry.roomId === roomId && entry.admitted
      && (ignoreTurn || entry.turn === undefined) && !inInbox(agent, `${REQUEST_PREFIX}${roomId}:${eventId}`)).map(([eventId]) => eventId)
  }

  async function finishTurn(roomId, turn) {
    load()
    const own = [...tracked].filter(([, entry]) => entry.turn === turn).map(([eventId]) => eventId)
    await release([...own, ...dropped(roomId)])
  }

  async function sweep(roomId) {
    load()
    await release(dropped(roomId))
  }

  async function resume() {
    load()
    const idle = new Set([...tracked.values()].map((entry) => entry.roomId).filter((roomId) => {
      const agent = agentOf(roomId)
      return agent === undefined || agent.status === undefined || agent.status === 'idle'
    }))
    for (const roomId of idle) await release(dropped(roomId, { ignoreTurn: true }))
  }

  return { emojiFor, mark, admitted, attach, finishTurn, sweep, resume, release }
}
