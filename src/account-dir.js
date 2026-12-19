import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir } from './constants.js'

export function accountKey(homeserver, userId) {
  return createHash('sha256').update(`${homeserver}\n${userId}`).digest('hex').slice(0, 16)
}

export function accountDir(homeserver, userId, base = dataDir()) {
  return join(base, 'accounts', accountKey(homeserver, userId))
}

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

async function readSession(dir) {
  try {
    return JSON.parse(await readFile(join(dir, 'session.json'), 'utf8'))
  } catch {
    return undefined
  }
}

async function moveItems(items, from, to) {
  for (const item of items) {
    if (await exists(join(from, item)) && !(await exists(join(to, item)))) await rename(join(from, item), join(to, item))
  }
}

export async function prepareAccountDir({ homeserver, userId, customRecoveryKey = false, info, warn, base = dataDir() }) {
  const dir = accountDir(homeserver, userId, base)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await chmod(join(base, 'accounts'), 0o700)
  await chmod(dir, 0o700)
  const legacy = join(base, 'account')
  if (!(await exists(legacy))) return dir
  const items = ['state.json', ...(customRecoveryKey ? [] : ['recovery-key']), 'account']
  const stored = await readSession(legacy)
  if (stored?.homeserver === homeserver && stored?.account === userId && !(await exists(join(dir, 'account')))) {
    await moveItems(items, base, dir)
    info(`the account store moved to ${dir}`)
    return dir
  }
  const quarantine = join(base, 'quarantine', `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`)
  await mkdir(quarantine, { recursive: true, mode: 0o700 })
  await chmod(join(base, 'quarantine'), 0o700)
  await moveItems(items, base, quarantine)
  const owner = stored === undefined ? 'an unreadable session' : `${stored.account} on ${stored.homeserver}`
  warn(`the account store from before this version (${owner}) was not used for ${userId} on ${homeserver}; it was moved to ${quarantine}, not deleted`)
  return dir
}
