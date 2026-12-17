import { lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { transcribe, transcriptNote } from '@soffits/dsh-plugin-sdk/channel'
import { MAX_FILE_BYTES, MEDIA_RETENTION_MS } from './constants.js'
import { clip } from './text.js'

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
const MEDIA_TYPES = new Set(['m.image', 'm.file', 'm.audio', 'm.video'])

export function replyTargetOf(content) {
  const id = content?.['m.relates_to']?.['m.in_reply_to']?.event_id
  return typeof id === 'string' ? id : undefined
}

export function ownText(content) {
  let body = String(content?.body ?? '')
  if (replyTargetOf(content) !== undefined && body.startsWith('> ')) {
    const lines = body.split('\n')
    let index = 0
    while (index < lines.length && lines[index].startsWith('>')) index += 1
    body = lines.slice(index).join('\n')
  }
  return body.trim()
}

export function hasMedia(content) {
  return MEDIA_TYPES.has(content?.msgtype)
}

export function replyInfo(target, { botId, senderId, sentRecord, names = {}, trusted = true } = {}) {
  if (target === undefined) return undefined
  const content = target.content ?? {}
  const details = []
  let text = hasMedia(content) || !trusted ? undefined : ownText(content)
  if (hasMedia(content) && trusted) details.push(`contains ${content.msgtype.slice(2)} "${content.body ?? ''}"`)
  let from
  if (target.sender === botId) {
    from = { role: 'assistant' }
    if (sentRecord !== undefined) {
      details.unshift('posted by the bot on behalf of another sender')
      if (sentRecord.job) from = { kind: 'cron-job', channel: 'cron', id: sentRecord.job, name: sentRecord.job }
      else if (sentRecord.fromSession) from = { kind: 'dsh-session', channel: 'dsh', id: sentRecord.fromSession }
      else if (sentRecord.label) from = { kind: 'external', channel: 'external', id: sentRecord.label, name: sentRecord.label }
      if (typeof sentRecord.text === 'string' && sentRecord.text.length > 0) text = sentRecord.text
    }
  } else if (target.sender === senderId) {
    from = { role: 'sender' }
  } else {
    from = { kind: 'matrix-user', channel: 'matrix', id: target.sender, ...(names[target.sender] ? { name: names[target.sender] } : {}) }
  }
  return {
    from,
    ...(typeof target.origin_server_ts === 'number' ? { sentAt: target.origin_server_ts } : {}),
    ...(text ? { text } : {}),
    ...(details.length > 0 ? { details } : {}),
  }
}

export function fileNameOf(content, eventId) {
  const given = String(content.filename ?? content.body ?? '').split('/').pop().replace(/[^\p{L}\p{N}._ -]/gu, '_').trim()
  if (given.length > 0 && given.length <= 120 && given !== '.' && given !== '..') return given
  const extension = extname(given) || ''
  const stem = eventId.replace(/[^A-Za-z0-9]/gu, '').slice(0, 24)
  return `${stem.length > 0 ? stem : 'file'}${extension}`
}

export async function pruneMedia(mediaDir, now = Date.now()) {
  const entries = await readdir(mediaDir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const path = join(mediaDir, entry.name)
    const info = await lstat(path).catch(() => undefined)
    if (info !== undefined && now - info.mtimeMs > MEDIA_RETENTION_MS) await rm(path, { recursive: true, force: true })
  }
}

export async function composePrompt(event, options) {
  const { download, mediaDir, attachments: store, voice, signal, warn } = options
  const content = event.content ?? {}
  const lines = []
  const blocks = []
  if (hasMedia(content)) {
    const name = fileNameOf(content, event.event_id)
    const declared = Number(content.info?.size)
    if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) {
      lines.push(`[File "${name}" (${declared} bytes) is too large to fetch]`)
    } else {
      const data = await download(content)
      if (data.length > MAX_FILE_BYTES) {
        lines.push(`[File "${name}" (${data.length} bytes) is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB]`)
      } else {
        const eventDir = event.event_id.replace(/[^A-Za-z0-9]/gu, '').slice(0, 40)
        const dir = join(mediaDir, eventDir.length > 0 ? eventDir : 'file')
        await mkdir(dir, { recursive: true, mode: 0o700 })
        const path = join(dir, name)
        await writeFile(path, data, { mode: 0o600, flag: 'wx' })
        const voiceMessage = content['org.matrix.msc3245.voice'] !== undefined
        if (content.msgtype === 'm.audio' && voice.mode !== 'off') {
          const media = { kind: voiceMessage ? 'voice message' : 'audio file', name, seconds: content.info?.duration > 0 ? Math.round(content.info.duration / 1000) : undefined }
          try {
            const result = await transcribe({ ...voice, path, signal })
            lines.push(transcriptNote(media, { ...result, path }, 'Matrix'))
          } catch (error) {
            lines.push(transcriptNote(media, { path, error: error?.message ?? String(error) }, 'Matrix'))
          }
        } else {
          lines.push(`[${content.msgtype === 'm.image' ? 'Picture' : 'File'} "${name}", saved at ${path}]`)
        }
        if (store !== undefined) {
          try {
            const mediaType = String(content.info?.mimetype ?? '').toLowerCase()
            let block
            if (IMAGE_TYPES.has(mediaType)) {
              try {
                block = { type: 'image', attachment: await store.saveImage({ data, mediaType, name }) }
              } catch (error) {
                warn?.(`${name} kept as a file, not an image: ${error?.message ?? error}`)
              }
            }
            block ??= { type: 'file', attachment: await store.saveFile({ data, name }) }
            blocks.push(block)
          } catch (error) {
            warn?.(`${name} not attached: ${error?.message ?? error}`)
          }
        }
      }
    }
    const caption = typeof content.filename === 'string' && content.body !== content.filename ? String(content.body ?? '').trim() : ''
    if (caption.length > 0) lines.push(caption)
  } else {
    const body = ownText(content)
    if (body.length > 0) lines.push(content.msgtype === 'm.emote' ? `* ${body}` : body)
  }
  return { text: lines.join('\n'), attachments: blocks }
}
