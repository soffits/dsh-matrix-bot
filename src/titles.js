import { chatTitle, requestChatName, syncChatTitle } from '@soffits/dsh-plugin-sdk/channel'

export const TITLE_SOURCE = 'Matrix'

export function roomTitle(person, room, name) {
  return chatTitle(TITLE_SOURCE, person, room || 'Matrix room', name)
}

export function createTitles({ ctx, getStore, warn }) {
  function roomOf(sessionId) {
    const store = getStore()
    const roomId = store?.roomOfSession(sessionId)
    const record = roomId === undefined ? undefined : store.room(roomId)
    const service = ctx.get('sessionTitle')
    const session = ctx.get('agents')?.get(sessionId)?.session
    if (record === undefined || service === undefined || session === undefined) return undefined
    const own = [record.placeholderTitle, record.titleBase].filter((title) => typeof title === 'string')
    return { store, roomId, record, titles: { service, session, base: roomTitle(record.person, record.roomName), own } }
  }

  async function apply(sessionId) {
    const room = roomOf(sessionId)
    if (room === undefined) return
    const { store, roomId, record, titles } = room
    try {
      const pinned = syncChatTitle(titles)
      await store.describeRoom(roomId, { titleBase: titles.base, placeholderTitle: pinned ?? record.placeholderTitle })
    } catch (error) {
      warn(`title of ${sessionId} not set: ${error?.message ?? error}`)
    }
  }

  function start(sessionId) {
    const room = roomOf(sessionId)
    if (room !== undefined) requestChatName({ ...room.titles, warn })
  }

  return { apply, start }
}
