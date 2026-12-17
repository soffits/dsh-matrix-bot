import MarkdownIt from 'markdown-it'
import { MAX_MESSAGE_TEXT } from './constants.js'

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true })
const IMAGE_PATH = /\.(?:png|jpe?g|gif|webp)$/iu

export function localImagePaths(markdown) {
  const found = []
  const pattern = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\s*\)/gu
  let fenced = false
  for (const line of String(markdown ?? '').split('\n')) {
    if (/^\s*```/u.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    for (const match of line.split(/`[^`]*`/gu).join(' ').matchAll(pattern)) {
      let target = (match[1] ?? match[2]).trim()
      if (/^file:\/\//iu.test(target)) {
        try {
          target = decodeURIComponent(new URL(target).pathname)
        } catch {
          continue
        }
      }
      if (target.startsWith('/') && IMAGE_PATH.test(target) && !found.includes(target)) found.push(target)
    }
  }
  return found
}

export function toHtml(text) {
  return markdown.render(String(text ?? '')).trim()
}

export function splitText(text, limit = MAX_MESSAGE_TEXT) {
  const parts = []
  let rest = String(text ?? '').trim()
  while (rest.length > limit) {
    const window = rest.slice(0, limit)
    let cut = window.lastIndexOf('\n\n')
    if (cut < limit / 2) cut = window.lastIndexOf('\n')
    if (cut < limit / 2) cut = window.lastIndexOf(' ')
    if (cut < limit / 2) cut = limit
    parts.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  if (rest.length > 0) parts.push(rest)
  return parts
}

export function clip(text, max) {
  const value = String(text ?? '').trim()
  if (value.length <= max) return value
  const cut = value.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${space > max * 0.6 ? cut.slice(0, space) : cut}…`
}
