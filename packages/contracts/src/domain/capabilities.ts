import { z } from 'zod'

const name = z.string().trim().min(1).max(60)
const server = z.object({
  name,
  url: z.string().regex(/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/mcp$/).refine(value => {
    try { return Number(new URL(value).port) >= 1024 } catch { return false }
  }, '请使用 http://127.0.0.1:端口/mcp，端口范围 1024–65535'),
})
const skill = z.object({ name, body: z.string().trim().min(1).max(6000) })
export const libraryAction = z.discriminatedUnion('action', [
  skill.extend({ action: z.literal('skill') }),
  server.extend({ action: z.literal('discover') }),
  server.extend({ action: z.literal('connect'), trusted: z.literal(true) }),
  z.object({ action: z.literal('remove'), id: z.string().uuid() }),
])
export const capabilityFields = {
  skillIds: z.array(z.string().max(80)).max(8).optional(),
  mcpToolIds: z.array(z.string().max(180)).max(8).optional(),
}
export type Skill = z.infer<typeof skill> & { id: string }
export type McpTool = { id: string; name: string; description: string; inputSchema: Record<string, unknown> }
export type McpService = z.infer<typeof server> & { id: string; tools: McpTool[] }
export type Library = { skills: Skill[]; services: McpService[] }
export type Bindings = { skillIds?: string[]; mcpToolIds?: string[] }
