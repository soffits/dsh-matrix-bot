import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { accountDir, accountKey, prepareAccountDir } from '../src/account-dir.js'

const X = { homeserver: 'https://one.example', userId: '@bot:one.example' }
const Y = { homeserver: 'https://two.example', userId: '@bot:two.example' }

async function freshBase() {
  return mkdtemp(join(tmpdir(), 'account-dir-'))
}

async function legacyStore(owner, { session = true } = {}) {
  const base = await freshBase()
  await mkdir(join(base, 'account', 'crypto'), { recursive: true })
  if (session) await writeFile(join(base, 'account', 'session.json'), JSON.stringify({ homeserver: owner.homeserver, account: owner.userId, accessToken: 'token', deviceId: `DEVICE-${owner.userId}` }))
  await writeFile(join(base, 'account', 'sync.json'), `sync of ${owner.userId}`)
  await writeFile(join(base, 'state.json'), `state of ${owner.userId}`)
  await writeFile(join(base, 'recovery-key'), `key of ${owner.userId}`)
  return base
}

function recorder() {
  const lines = []
  return { lines, info: (line) => lines.push(['info', line]), warn: (line) => lines.push(['warn', line]) }
}

const read = (...parts) => readFile(join(...parts), 'utf8')
const exists = (path) => stat(path).then(() => true, () => false)
const mode = async (path) => (await stat(path)).mode & 0o777

test('the key tells apart pairs that only differ in where one value ends', () => {
  assert.notEqual(accountKey('a', 'bc'), accountKey('ab', 'c'))
  assert.match(accountKey(X.homeserver, X.userId), /^[0-9a-f]{16}$/u)
  assert.equal(accountDir(X.homeserver, X.userId, '/base'), join('/base', 'accounts', accountKey(X.homeserver, X.userId)))
})

test('a clean install gets an empty private directory for the account and nothing is moved', async () => {
  const base = await freshBase()
  const log = recorder()
  const dir = await prepareAccountDir({ ...X, base, ...log })
  assert.equal(dir, accountDir(X.homeserver, X.userId, base))
  assert.deepEqual(await readdir(dir), [])
  assert.equal(await mode(dir), 0o700)
  assert.equal(await mode(join(base, 'accounts')), 0o700)
  assert.deepEqual(log.lines, [])
  assert.ok(!(await exists(join(base, 'quarantine'))))
})

test('a store from before this layout moves whole into the directory of the account it belongs to', async () => {
  const base = await legacyStore(X)
  const log = recorder()
  const dir = await prepareAccountDir({ ...X, base, ...log })
  assert.equal(await read(dir, 'account', 'sync.json'), `sync of ${X.userId}`)
  assert.equal(JSON.parse(await read(dir, 'account', 'session.json')).deviceId, `DEVICE-${X.userId}`)
  assert.equal(await read(dir, 'state.json'), `state of ${X.userId}`)
  assert.equal(await read(dir, 'recovery-key'), `key of ${X.userId}`)
  for (const item of ['account', 'state.json', 'recovery-key', 'quarantine']) assert.ok(!(await exists(join(base, item))), item)
  assert.deepEqual(log.lines.map(([level]) => level), ['info'])
  await prepareAccountDir({ ...X, base, ...recorder() })
  assert.equal(await read(dir, 'state.json'), `state of ${X.userId}`)
})

test('a store that belongs to another account is quarantined untouched, and the new account starts clean', async () => {
  const base = await legacyStore(X)
  const log = recorder()
  const dir = await prepareAccountDir({ ...Y, base, ...log })
  assert.deepEqual(await readdir(dir), [])
  const [folder, ...more] = await readdir(join(base, 'quarantine'))
  assert.deepEqual(more, [])
  const kept = join(base, 'quarantine', folder)
  assert.equal(await read(kept, 'account', 'sync.json'), `sync of ${X.userId}`)
  assert.equal(await read(kept, 'state.json'), `state of ${X.userId}`)
  assert.equal(await read(kept, 'recovery-key'), `key of ${X.userId}`)
  for (const item of ['account', 'state.json', 'recovery-key']) assert.ok(!(await exists(join(base, item))), item)
  assert.equal(log.lines.length, 1)
  assert.equal(log.lines[0][0], 'warn')
  assert.ok(log.lines[0][1].includes(X.userId) && log.lines[0][1].includes(kept))
})

test('both halves of the ownership check count: another user on the same server, another spelling of the same server', async () => {
  for (const other of [{ homeserver: X.homeserver, userId: '@other:one.example' }, { homeserver: `${X.homeserver}/`, userId: X.userId }]) {
    const base = await legacyStore(X)
    const dir = await prepareAccountDir({ ...other, base, ...recorder() })
    assert.deepEqual(await readdir(dir), [], JSON.stringify(other))
    assert.equal((await readdir(join(base, 'quarantine'))).length, 1, JSON.stringify(other))
  }
})

test('a store whose login cannot be read is quarantined, since it is not shown to be the same account', async () => {
  const base = await legacyStore(X, { session: false })
  const log = recorder()
  const dir = await prepareAccountDir({ ...X, base, ...log })
  assert.deepEqual(await readdir(dir), [])
  assert.equal((await readdir(join(base, 'quarantine'))).length, 1)
  assert.match(log.lines[0][1], /unreadable/u)
})

test('a recovery key file set in the settings is never moved', async () => {
  for (const owner of [X, Y]) {
    const base = await legacyStore(owner)
    const dir = await prepareAccountDir({ ...X, customRecoveryKey: true, base, ...recorder() })
    assert.equal(await read(base, 'recovery-key'), `key of ${owner.userId}`)
    assert.ok(!(await exists(join(dir, 'recovery-key'))))
    assert.ok(!(await exists(join(base, 'state.json'))))
  }
})

test('switching to another account and back keeps each account\'s own login and state', async () => {
  const base = await legacyStore(X)
  const first = await prepareAccountDir({ ...X, base, ...recorder() })
  const second = await prepareAccountDir({ ...Y, base, ...recorder() })
  await writeFile(join(second, 'state.json'), 'state of Y')
  const again = await prepareAccountDir({ ...X, base, ...recorder() })
  assert.equal(again, first)
  assert.notEqual(second, first)
  assert.equal(JSON.parse(await read(first, 'account', 'session.json')).deviceId, `DEVICE-${X.userId}`)
  assert.equal(await read(first, 'state.json'), `state of ${X.userId}`)
  assert.equal(await read(second, 'state.json'), 'state of Y')
  assert.ok(!(await exists(join(base, 'quarantine'))))
})

test('a move that was cut short finishes at the next start', async () => {
  const base = await legacyStore(X)
  const dir = accountDir(X.homeserver, X.userId, base)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'state.json'), `state of ${X.userId}`)
  await rm(join(base, 'state.json'))
  const log = recorder()
  await prepareAccountDir({ ...X, base, ...log })
  assert.equal(await read(dir, 'state.json'), `state of ${X.userId}`)
  assert.equal(await read(dir, 'recovery-key'), `key of ${X.userId}`)
  assert.equal(await read(dir, 'account', 'sync.json'), `sync of ${X.userId}`)
  assert.ok(!(await exists(join(base, 'account'))))
  assert.deepEqual(log.lines.map(([level]) => level), ['info'])
})

test('a store for the same account that already exists is not overwritten by an older one', async () => {
  const base = await legacyStore(X)
  const dir = accountDir(X.homeserver, X.userId, base)
  await mkdir(join(dir, 'account'), { recursive: true })
  await writeFile(join(dir, 'account', 'sync.json'), 'newer')
  const log = recorder()
  await prepareAccountDir({ ...X, base, ...log })
  assert.equal(await read(dir, 'account', 'sync.json'), 'newer')
  assert.equal((await readdir(join(base, 'quarantine'))).length, 1)
  assert.equal(log.lines[0][0], 'warn')
})
