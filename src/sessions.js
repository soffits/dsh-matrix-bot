import { basename } from 'node:path'
import { appendAccessMode, attachToWorkspace, claimSession, createSession, removePending, storedTitle } from '@soffits/dsh-plugin-sdk/channel'
import { REQUEST_PREFIX } from './constants.js'

export async function createRoomSession(ctx, { cwd, preset, model, roomId, claim, warn }) {
  const presets = ctx.get('agentPresets')
  const setup = preset && presets !== undefined
    ? async (agentCtx) => {
      try {
        await presets.mount(agentCtx, preset)
      } catch (error) {
        warn(`preset ${preset} not mounted: ${error?.message ?? error}`)
      }
    }
    : undefined
  const agent = await createSession(ctx, { cwd, preset, setup, warn })
  const sessionId = agent.session?.id ?? agent.id
  if (model !== undefined) {
    try {
      agent.model.select(model)
    } catch (error) {
      warn(`could not start ${sessionId} on ${model.provider}/${model.model}: ${error?.message ?? error}`)
    }
  }
  if (claim) await claimSession(agent, { text: `[This session belongs to Matrix room ${roomId}]`, rpcPrefix: 'matrix-claim' })
  await attachToWorkspace(ctx, sessionId, cwd, warn)
  return agent
}

export function clearRoomInbox(agent, roomId) {
  const prefix = `${REQUEST_PREFIX}${roomId}:`
  return removePending(agent, (requestId) => requestId.startsWith(prefix))
}

export async function sessionTitle(ctx, sessionId, header) {
  const title = await storedTitle(ctx, sessionId)
  if (title !== undefined) return title
  const base = typeof header?.cwd === 'string' && header.cwd.length > 0 ? basename(header.cwd) : 'Session'
  return `${base} · ${String(sessionId).slice(-6)}`
}

export function currentPermission(ctx, agent) {
  const service = ctx.get('permissionPresets')
  try {
    if (agent !== undefined && typeof service?.current === 'function') return service.current(agent.session)
  } catch {
  }
  return service?.defaultPreset
}

export function permissionOptions(ctx) {
  try {
    const options = ctx.get('permissionPresets')?.catalog()?.options
    if (Array.isArray(options) && options.length > 0) return options.map((option) => ({ value: option.value, name: option.name ?? option.value }))
  } catch {
  }
  return [{ value: 'workspace-write', name: 'workspace-write' }, { value: 'danger-full-access', name: 'danger-full-access' }]
}

export function setPermission(ctx, agent, value) {
  const service = ctx.get('permissionPresets')
  if (typeof service?.set === 'function') {
    service.set(agent.session, value)
    return
  }
  if (!appendAccessMode(agent.session, value)) throw new Error(`unknown access mode ${value}`)
}
