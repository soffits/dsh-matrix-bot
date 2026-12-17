import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'matrix-bot'

export const SERVICE_NAME = 'matrixRooms'

export function dataDir() {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'matrix')
}

export function spoolDir() {
  return join(dataDir(), 'spool')
}

export const MAX_MESSAGE_TEXT = 12_000

export const WORKING_REACTION = '⏳'

export const STEER_REACTION = '👀'

export const ALLOW_REACTION = '👍'
export const DENY_REACTION = '👎'

export const NUMBER_REACTIONS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟']

export const REQUEST_PREFIX = 'matrix:'

export const POST_SOURCE_KIND = 'matrix-post'

export const MAX_FILE_BYTES = 50 * 1024 * 1024

export const MEDIA_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

export const STREAM_EDIT_MS = 2_000

export const TYPING_MS = 30_000

export const COMMAND_PREFIXES = ['!', '/']

export const MSC4332_COMMANDS = 'org.matrix.msc4332.commands'
export const MSC4332_COMMAND = 'org.matrix.msc4332.command'
export const MSC4391_DESCRIPTION = 'org.matrix.msc4391.command_description'
export const MSC4391_COMMAND = 'org.matrix.msc4391.command'
