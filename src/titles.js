export const TITLE_SOURCE = 'Matrix'

const FALLBACK_WORDS = 8

function clean(value) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim()
}

export function roomTitle(person, task) {
  return `${TITLE_SOURCE}-${clean(person) || 'unknown'}-${clean(task)}`
}

export function taskOf(title, persons) {
  const value = clean(title)
  for (const person of persons) {
    if (person === undefined || person === null) continue
    const prefix = `${TITLE_SOURCE}-${clean(person) || 'unknown'}-`
    if (value.startsWith(prefix)) return value.slice(prefix.length)
  }
  return value
}

export function firstMessageTask(events) {
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type !== 'user/message' || event.data?.source?.kind !== 'user') continue
    const text = (event.data.content ?? []).filter((block) => block?.type === 'text').map((block) => block.text).join('\n')
    const body = text.split('\n').filter((line) => !/^\[[^\]]*\]$/u.test(line.trim())).join(' ')
    const words = clean(body).split(' ').filter(Boolean)
    if (words.length > 0) return words.slice(0, FALLBACK_WORDS).join(' ')
  }
  return ''
}

export function syncTitle({ service, session, person, earlier = [], placeholder, previous, warn }) {
  if (service === undefined || session === undefined) return previous
  let current
  try {
    current = service.get(session)
  } catch (error) {
    warn?.(`title not read for ${session.id}: ${error?.message ?? error}`)
    return previous
  }
  const placeholderTitle = roomTitle(person, placeholder)
  if (current === undefined || (current.source?.kind === 'user' && current.title === previous && previous !== placeholderTitle)) {
    service.rename(session, placeholderTitle)
    return placeholderTitle
  }
  if (current.source?.kind === 'user') return previous
  let task = taskOf(current.title, [person, ...earlier])
  if (current.source?.kind === 'fallback' && /^\[Matrix message from/u.test(task)) {
    task = firstMessageTask(typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []) || placeholder
  }
  const wanted = roomTitle(person, task)
  if (wanted !== current.title) {
    session.append('session/title', {
      title: wanted,
      messageSeqs: Array.isArray(current.messageSeqs) ? [...current.messageSeqs] : [],
      source: current.source,
    })
  }
  return previous
}

export function showsPlaceholder(service, session, previous) {
  try {
    const current = service.get(session)
    return current?.source?.kind === 'user' && current.title === previous
  } catch {
    return false
  }
}

export function createTitles({ ctx, getStore, warn }) {
  const requests = new Set()

  async function apply(sessionId) {
    const store = getStore()
    const roomId = store?.roomOfSession(sessionId)
    const record = roomId === undefined ? undefined : store.room(roomId)
    const session = ctx.get('agents')?.get(sessionId)?.session
    if (record === undefined || session === undefined) return
    try {
      const person = record.person ?? record.roomName ?? roomId
      const placeholder = record.roomName || 'Matrix room'
      const placeholderTitle = syncTitle({
        service: ctx.get('sessionTitle'),
        session,
        person,
        earlier: record.titlePersons ?? [],
        placeholder,
        previous: record.placeholderTitle,
        warn,
      })
      const titlePersons = [person, ...(record.titlePersons ?? []).filter((name) => name !== person)].slice(0, 5)
      await store.describeRoom(roomId, { placeholderTitle, titlePersons })
    } catch (error) {
      warn(`title of ${sessionId} not set: ${error?.message ?? error}`)
    }
  }

  function start(sessionId) {
    const store = getStore()
    const roomId = store?.roomOfSession(sessionId)
    const service = ctx.get('sessionTitle')
    const session = ctx.get('agents')?.get(sessionId)?.session
    if (roomId === undefined || session === undefined || typeof service?.refresh !== 'function' || requests.has(sessionId)) return
    if (!showsPlaceholder(service, session, store.room(roomId)?.placeholderTitle)) return
    const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
    if (!events.some((event) => event?.type === 'user/message' && event.data?.source?.kind === 'user')) return
    requests.add(sessionId)
    Promise.resolve()
      .then(() => service.refresh(session))
      .catch((error) => warn(`title of ${sessionId} not generated: ${error?.message ?? error}`))
      .finally(() => requests.delete(sessionId))
  }

  return { apply, start }
}
