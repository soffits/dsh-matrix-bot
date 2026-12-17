import { basename } from 'node:path'
import { cutSilent, messageAnswer } from '@soffits/dsh-plugin-sdk/channel'
import { REQUEST_PREFIX, STREAM_EDIT_MS, TYPING_MS } from './constants.js'
import { clip, localImagePaths, splitText } from './text.js'

export function eventOfRequest(rpcId) {
  if (typeof rpcId !== 'string' || !rpcId.startsWith(REQUEST_PREFIX)) return undefined
  const start = rpcId.indexOf(':$')
  return start === -1 ? undefined : rpcId.slice(start + 1)
}

export function createTurns({ ctx, getStore, isRunning, setting, outbound, reactions, roomState, publishStatus, fireAndForget, messageOf, setTyping }) {
  const { queueOut, notice, sendText, editText, sendFiles, checkFiles, redact } = outbound
  const sessionTurns = new Map()

  function turnsOf(sessionId) {
    let entry = sessionTurns.get(sessionId)
    if (entry === undefined) {
      entry = { current: undefined, turns: new Map(), pendingOurs: undefined, pendingIds: [], lastOurs: false }
      sessionTurns.set(sessionId, entry)
    }
    return entry
  }

  function turnKey(sessionId, turn) {
    return `${sessionId}\u0000${turn}`
  }

  function currentTurn(sessionId) {
    const entry = sessionTurns.get(sessionId)
    return entry?.current === undefined ? undefined : entry.turns.get(entry.current)
  }

  function delivered(turn) {
    return turn !== undefined && (turn.ours || turn.goal || turn.mirrored)
  }

  function startTyping(roomId, turn) {
    if (turn.typing !== undefined) return
    const renew = () => { void setTyping(roomId, true, TYPING_MS).catch(() => {}) }
    renew()
    turn.typing = setInterval(renew, TYPING_MS - 5_000)
    turn.typing.unref?.()
  }

  function stopTyping(roomId, turn) {
    if (turn.typing === undefined) return
    clearInterval(turn.typing)
    turn.typing = undefined
    void setTyping(roomId, false, 0).catch(() => {})
  }

  function onStream(sessionId, frame) {
    const store = getStore()
    const roomId = store?.roomOfSession(sessionId)
    const turn = currentTurn(sessionId)
    if (roomId === undefined || turn === undefined || !delivered(turn) || setting('streaming', true) !== true) return
    const chunk = frame?.type === 'chunk' ? frame.chunk : undefined
    if (chunk?.type === 'block-start' && chunk.blockType === 'text') {
      turn.stream.text = ''
      return
    }
    if (chunk?.type !== 'text-delta' || typeof chunk.text !== 'string') return
    turn.stream.text += chunk.text
    scheduleFlush(roomId, turn)
  }

  function scheduleFlush(roomId, turn) {
    const stream = turn.stream
    if (stream.timer !== undefined || stream.closed) return
    const wait = Math.max(0, stream.lastFlush + STREAM_EDIT_MS - Date.now())
    stream.timer = setTimeout(() => {
      stream.timer = undefined
      void queueOut(roomId, () => flush(roomId, turn))
    }, wait)
    stream.timer.unref?.()
  }

  async function flush(roomId, turn) {
    const stream = turn.stream
    if (stream.closed) return
    const { text } = cutSilent(stream.text, { streaming: true })
    if (text.length === 0 || text === stream.shown) return
    const [visible] = splitText(text)
    stream.lastFlush = Date.now()
    if (stream.eventId === undefined) {
      const [eventId] = await sendText(roomId, visible, { replyTo: replyTarget(roomId, turn) })
      stream.eventId = eventId
    } else {
      await editText(roomId, stream.eventId, visible)
    }
    stream.shown = text
  }

  function onSessionEvent(session, event) {
    const store = getStore()
    if (store === undefined || !isRunning()) return
    const sessionId = session?.id
    const roomId = store.roomOfSession(sessionId)
    if (roomId === undefined) return
    const entry = turnsOf(sessionId)
    const mirror = setting('mirrorTurns', true) === true
    if (event.type === 'turn/start') {
      const record = {
        texts: [],
        sentTexts: [],
        ours: entry.pendingOurs !== undefined,
        lastPrompt: entry.pendingOurs,
        goal: false,
        mirrored: mirror,
        sent: false,
        stopped: false,
        typing: undefined,
        stream: { text: '', shown: '', eventId: undefined, timer: undefined, lastFlush: 0, closed: false },
      }
      entry.pendingOurs = undefined
      entry.current = event.data?.turn
      entry.turns.set(event.data?.turn, record)
      for (const eventId of entry.pendingIds) reactions.attach(eventId, turnKey(sessionId, event.data?.turn))
      entry.pendingIds = []
      if (delivered(record)) startTyping(roomId, record)
      return
    }
    const record = entry.current === undefined ? undefined : entry.turns.get(entry.current)
    if (event.type === 'user/message') {
      const source = event.data?.source
      const rpcId = typeof source?.rpcId === 'string' ? source.rpcId : ''
      const eventId = source?.kind === 'user' ? eventOfRequest(rpcId) : undefined
      if (eventId !== undefined) {
        if (record === undefined) {
          entry.pendingOurs = eventId
          entry.pendingIds.push(eventId)
        } else {
          record.ours = true
          record.lastPrompt = eventId
          reactions.attach(eventId, turnKey(sessionId, entry.current))
          startTyping(roomId, record)
        }
        return
      }
      if (rpcId.startsWith('matrix-claim:')) return
      if ((source?.kind === 'subagent-settled' || source?.kind === 'agent-message') && record !== undefined) {
        if (entry.lastOurs) {
          record.ours = true
          startTyping(roomId, record)
        }
        return
      }
      if (source?.kind === 'goal' && record !== undefined) record.goal = true
      if (!mirror) return
      const label = source?.kind === 'schedule' ? '⏰ Scheduled task' : source?.kind !== 'user' ? undefined : rpcId.startsWith('telegram') ? '✈️ From Telegram' : '🖥 From Web'
      if (label === undefined) return
      const content = Array.isArray(event.data?.content) ? event.data.content : []
      const text = content.filter((block) => block?.type === 'text').map((block) => block.text).join('\n').trim()
      const files = content.filter((block) => block?.type === 'image' || block?.type === 'file').length
      if (text.length === 0 && files === 0) return
      notice(roomId, `${label}:\n${clip(text, 3000)}${files === 0 ? '' : `\n📎 ${files}`}`)
      return
    }
    if (event.type === 'assistant/message') {
      const turn = entry.turns.get(event.data?.turn) ?? record
      const answer = messageAnswer(event.data?.message ?? event.data)
      if (turn !== undefined && answer.length > 0) turn.texts.push(answer)
      return
    }
    if (event.type === 'deliverables/presented') {
      const turn = entry.turns.get(event.data?.turn) ?? record
      if (turn !== undefined && !delivered(turn)) return
      const paths = (Array.isArray(event.data?.files) ? event.data.files : []).map((file) => file?.path).filter((path) => typeof path === 'string')
      if (paths.length === 0) return
      if (turn !== undefined) turn.sent = true
      void queueOut(roomId, () => forwardFiles(roomId, paths))
      return
    }
    if (event.type === 'goal/change') {
      fireAndForget('goal-change', () => announceGoal(roomId, sessionId))
      return
    }
    if (event.type === 'turn/end') {
      const turn = event.data?.turn
      const finished = entry.turns.get(turn)
      if (finished !== undefined) {
        entry.lastOurs = finished.ours
        stopTyping(roomId, finished)
        if (finished.stream.timer !== undefined) clearTimeout(finished.stream.timer)
        finished.stream.timer = undefined
        finished.stream.closed = true
      }
      entry.turns.delete(turn)
      if (entry.current === turn) entry.current = undefined
      void queueOut(roomId, async () => {
        try {
          if (finished !== undefined) await deliverTurn(roomId, finished, event.data?.reason)
        } finally {
          await reactions.finishTurn(roomId, turnKey(sessionId, turn))
        }
      })
    }
  }

  async function forwardFiles(roomId, paths, { quiet = false, images = false } = {}) {
    const failed = []
    const root = getStore().room(roomId)?.cwd ?? setting('cwd', process.cwd())
    for (const path of paths) {
      try {
        await sendFiles(roomId, await checkFiles([path], { roots: [root], images }))
      } catch (error) {
        if (!quiet) failed.push(`${basename(path)}: ${messageOf(error)}`)
      }
    }
    if (failed.length > 0) await sendText(roomId, `⚠️ Could not send:\n${failed.join('\n')}`, { plain: true, notice: true })
  }

  function replyTarget(roomId, turn) {
    const room = roomState(roomId)
    return turn.ours && typeof turn.lastPrompt === 'string' && room.lastInbound !== turn.lastPrompt ? turn.lastPrompt : undefined
  }

  async function deliverTurn(roomId, turn, reason) {
    const live = turn.stream.eventId
    const dropLive = () => (live === undefined ? undefined : redact(roomId, live).catch(() => {}))
    if (!delivered(turn)) return
    if (turn.stopped || reason?.kind === 'aborted' || reason?.kind === 'blocked') {
      await dropLive()
      return
    }
    const sent = new Set(turn.sentTexts.map(sameText))
    const { text, silent } = cutSilent(turn.texts.filter((part) => !sent.has(sameText(part))).join('\n\n'))
    if (reason?.kind === 'error' && text.length === 0) {
      await dropLive()
      await sendText(roomId, `❌ ${reason.error?.message ?? 'The turn failed.'}`, { plain: true, notice: true })
      return
    }
    if (text.length > 0) {
      const [first, ...rest] = splitText(text)
      if (live === undefined) await sendText(roomId, text, { replyTo: replyTarget(roomId, turn) })
      else {
        if (first !== turn.stream.shown) await editText(roomId, live, first)
        for (const part of rest) await sendText(roomId, part)
      }
      const images = localImagePaths(text)
      if (images.length > 0) await forwardFiles(roomId, images, { quiet: true, images: true })
      await publishStatus({ lastReplyAt: Date.now() })
      return
    }
    await dropLive()
    if (turn.ours && !silent && !turn.sent && reason?.kind !== 'error') await sendText(roomId, '✅ Done.', { plain: true, notice: true })
  }

  function sameText(text) {
    return String(text).replace(/\s+/gu, ' ').trim()
  }

  async function announceGoal(roomId, sessionId) {
    const goals = ctx.get('goals')
    const agent = ctx.get('agents')?.get(sessionId)
    if (goals === undefined || agent === undefined) return
    const view = goals.get(agent)
    const room = roomState(roomId)
    const phase = view === undefined ? 'none' : view.phase
    if (room.goalPhase === phase) return
    const previous = room.goalPhase
    room.goalPhase = phase
    if (previous === undefined) return
    if (phase === 'complete') await notice(roomId, `🎯 Goal complete: ${clip(view.objective, 300)}`)
    else if (phase === 'blocked') await notice(roomId, `🎯 Goal blocked: ${clip(view.objective, 300)}`)
    else if (phase === 'paused') await notice(roomId, '🎯 Goal paused. !goal resume continues it.')
  }

  function dispose() {
    for (const entry of sessionTurns.values()) {
      for (const turn of entry.turns.values()) {
        if (turn.typing !== undefined) clearInterval(turn.typing)
        if (turn.stream.timer !== undefined) clearTimeout(turn.stream.timer)
      }
    }
  }

  return { onSessionEvent, onStream, currentTurn, dispose }
}
