import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  homeserver: z.string().default('').volatile(),
  allowInsecureHttp: z.boolean().default(false).volatile(),
  userId: z.string().default('').volatile(),
  passwordFile: z.string().default('').volatile(),
  recoveryKeyFile: z.string().default('').volatile(),
  deviceName: z.string().default('DSH').volatile(),
  displayName: z.string().default('').volatile(),
  avatar: z.string().default('').volatile(),
  spaceName: z.string().default('').volatile(),
  allowedUsers: z.array(z.object({
    userId: z.string().default(''),
    name: z.string().default(''),
  })).default([]).volatile(),
  cwd: z.string().default(process.cwd()).volatile(),
  agentPreset: z.string().default('').volatile(),
  mirrorTurns: z.boolean().default(true).volatile(),
  busyMessages: z.union(['steer', 'queue']).default('steer').volatile(),
  streaming: z.boolean().default(true).volatile(),
  transcriber: z.union(['dsh', 'command', 'off']).default('dsh').volatile(),
  transcribeLanguage: z.string().default('').volatile(),
  transcribeCommand: z.array(z.string()).default([]).volatile(),
  ffmpegPath: z.string().default('ffmpeg').volatile(),
})
