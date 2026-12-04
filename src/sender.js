import { nonEmpty } from '@soffits/dsh-plugin-sdk/channel'

export function matrixUserPrincipal(userId, { name, roomId, room } = {}) {
  if (nonEmpty(userId) === undefined) return undefined
  return {
    kind: 'matrix-user',
    channel: 'matrix',
    id: userId,
    ...(nonEmpty(name) === undefined ? {} : { name: nonEmpty(name) }),
    ...(nonEmpty(roomId) === undefined ? {} : { chat: { id: roomId, ...(nonEmpty(room) === undefined ? {} : { name: nonEmpty(room) }) } }),
  }
}
