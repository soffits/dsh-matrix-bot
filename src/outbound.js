import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { basename, extname, isAbsolute, relative, sep } from 'node:path'
import { MAX_FILE_BYTES } from './constants.js'
import { splitText, toHtml } from './text.js'

export function finalError(message) {
  return Object.assign(new Error(message), { retryable: false })
}

const MIME_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.wav': 'audio/wav',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json', '.zip': 'application/zip',
}

export function mediaKind(path) {
  const mimetype = MIME_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream'
  const msgtype = mimetype.startsWith('image/') ? 'm.image' : mimetype.startsWith('audio/') ? 'm.audio' : mimetype.startsWith('video/') ? 'm.video' : 'm.file'
  return { mimetype, msgtype }
}

export function textContent(text, { plain = false, notice = false, replyTo } = {}) {
  const content = { msgtype: notice ? 'm.notice' : 'm.text', body: text }
  if (!plain) {
    content.format = 'org.matrix.custom.html'
    content.formatted_body = toHtml(text)
  }
  if (typeof replyTo === 'string') content['m.relates_to'] = { 'm.in_reply_to': { event_id: replyTo } }
  return content
}

export function editContent(eventId, text, options = {}) {
  const fresh = textContent(text, { ...options, replyTo: undefined })
  return {
    ...fresh,
    body: `* ${fresh.body}`,
    ...(fresh.formatted_body === undefined ? {} : { formatted_body: `* ${fresh.formatted_body}` }),
    'm.new_content': fresh,
    'm.relates_to': { rel_type: 'm.replace', event_id: eventId },
  }
}

function insideRoot(root, path) {
  const rel = relative(root, path)
  return rel.length > 0 && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function looksLikeImage(head) {
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) return true
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true
  const ascii = head.subarray(0, 6).toString('latin1')
  if (ascii === 'GIF87a' || ascii === 'GIF89a') return true
  return head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP'
}

function openFlags() {
  return constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
}

export function createOutbound({ requireMatrix, roomState, reportError, messageOf }) {
  function queueOut(roomId, task) {
    const room = roomState(roomId)
    const run = room.out.catch(() => {}).then(task)
    room.out = run.catch((error) => reportError('send', error))
    return run
  }

  async function sendText(roomId, text, { replyTo, plain = false, notice = false } = {}) {
    const matrix = requireMatrix()
    const ids = []
    for (const [index, part] of splitText(text).entries()) {
      ids.push(await matrix.sendEvent(roomId, 'm.room.message', textContent(part, { plain, notice, replyTo: index === 0 ? replyTo : undefined })))
    }
    return ids
  }

  async function editText(roomId, eventId, text, options = {}) {
    return requireMatrix().sendEvent(roomId, 'm.room.message', editContent(eventId, text, options))
  }

  async function checkFiles(paths, { roots, images = false } = {}) {
    const allowed = roots === undefined
      ? undefined
      : (await Promise.all(roots.map((root) => realpath(root).catch(() => undefined)))).filter((root) => root !== undefined)
    const files = []
    for (const path of paths) {
      if (!isAbsolute(path)) throw finalError(`File paths must be absolute: ${path}`)
      const real = await realpath(path).catch((error) => { throw finalError(`${path}: ${messageOf(error)}`) })
      if (allowed !== undefined && !allowed.some((root) => insideRoot(root, real))) {
        throw finalError(`${path} is outside the session workspace`)
      }
      let handle
      try {
        handle = await open(real, openFlags())
      } catch (error) {
        throw finalError(`${path}: ${messageOf(error)}`)
      }
      try {
        const info = await handle.stat()
        if (!info.isFile()) throw finalError(`${path} is not a file`)
        if (info.size > MAX_FILE_BYTES) throw finalError(`${path} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`)
        if (images) {
          const head = Buffer.alloc(12)
          const { bytesRead } = await handle.read(head, 0, head.length, 0)
          if (mediaKind(real).msgtype !== 'm.image' || !looksLikeImage(head.subarray(0, bytesRead))) {
            throw finalError(`${basename(path)} is not an image`)
          }
        }
        files.push({ path: real, name: basename(real), size: info.size })
      } finally {
        await handle.close()
      }
    }
    return files
  }

  async function sendFiles(roomId, files) {
    const matrix = requireMatrix()
    const ids = []
    for (const file of files) {
      let handle
      try {
        handle = await open(file.path, openFlags())
      } catch (error) {
        throw finalError(`${file.path}: ${messageOf(error)}`)
      }
      let data
      try {
        const info = await handle.stat()
        if (!info.isFile()) throw finalError(`${file.path} is not a file`)
        if (info.size > MAX_FILE_BYTES) throw finalError(`${file.path} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`)
        data = await handle.readFile()
        if (data.length > MAX_FILE_BYTES) throw finalError(`${file.path} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`)
      } finally {
        await handle.close()
      }
      const { mimetype, msgtype } = mediaKind(file.path)
      const media = await matrix.upload(roomId, data, { name: file.name, mimetype })
      ids.push(await matrix.sendEvent(roomId, 'm.room.message', { msgtype, body: file.name, filename: file.name, info: { mimetype, size: data.length }, ...media }))
    }
    return ids
  }

  async function react(roomId, eventId, key) {
    return requireMatrix().sendEvent(roomId, 'm.reaction', { 'm.relates_to': { rel_type: 'm.annotation', event_id: eventId, key } })
  }

  async function redact(roomId, eventId) {
    return requireMatrix().redact(roomId, eventId)
  }

  function notice(roomId, text) {
    return queueOut(roomId, () => sendText(roomId, text, { plain: true, notice: true }))
  }

  return { queueOut, sendText, editText, checkFiles, sendFiles, react, redact, notice }
}
