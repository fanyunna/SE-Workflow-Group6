import { createServer } from 'node:http'
import type { Server, ServerResponse } from 'node:http'
import type { ModelMessage, ModelRequest, ModelRoute, ModelStreamEvent } from '@se-workflow/contracts'
import type { LlmAdapter } from '@se-workflow/contracts'

/** 本地回环测试服务记录到的请求。 */
export interface RecordedRequest {
  method: string
  url: string
  headers: Record<string, string | string[] | undefined>
  bodyText: string
  body: Record<string, unknown> | undefined
}

export interface FixtureServer {
  baseUrl: string
  requests: RecordedRequest[]
  close(): Promise<void>
}

export type FixtureHandler = (req: RecordedRequest, res: ServerResponse) => void | Promise<void>

/** 启动只监听 127.0.0.1 的临时 HTTP 服务（不访问外网、不使用固定端口）。 */
export async function startFixtureServer(handler: FixtureHandler): Promise<FixtureServer> {
  const requests: RecordedRequest[] = []
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)))
    req.on('end', () => {
      const bodyText = Buffer.concat(chunks).toString('utf8')
      let body: Record<string, unknown> | undefined
      try {
        const parsed: unknown = JSON.parse(bodyText)
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>
        }
      } catch {
        body = undefined
      }
      const record: RecordedRequest = {
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        bodyText,
        body,
      }
      requests.push(record)
      void Promise.resolve(handler(record, res)).catch(() => {
        try {
          res.destroy()
        } catch {
          // 忽略测试服务清理异常
        }
      })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('测试服务未拿到端口')
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    async close() {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 写 SSE 响应头并立即 flush，便于客户端逐块读取。 */
export function sseHead(res: ServerResponse): void {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
  res.flushHeaders()
}

export function sendSseData(res: ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

export function sendSseEvent(res: ServerResponse, event: string, payload: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
}

/** 以很小的字节块 + 短暂延迟写出原始文本，强制把多字节 UTF-8 字符拆到多个 TCP 分片里。 */
export async function writeInSlices(res: ServerResponse, text: string, chunkBytes = 7, delayMs = 1): Promise<void> {
  const buf = Buffer.from(text, 'utf8')
  for (let offset = 0; offset < buf.length; offset += chunkBytes) {
    if (res.destroyed || res.writableEnded) return
    res.write(buf.subarray(offset, offset + chunkBytes))
    await sleep(delayMs)
  }
}

export function jsonResponse(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(JSON.stringify(body))
}

export const TEST_API_KEY = 'sk-test-runtime-0123456789abcdef'

export function makeRoute(overrides: Partial<ModelRoute> & { baseUrl: string }): ModelRoute {
  return {
    providerId: 'deepseek',
    modelId: 'deepseek-flash',
    protocol: 'chat_completions',
    apiKey: TEST_API_KEY,
    thinking: true,
    effort: 'high',
    ...overrides,
  }
}

export function makeRequest(
  route: ModelRoute,
  messages: ModelMessage[],
  overrides: Partial<Pick<ModelRequest, 'tools' | 'maxOutputTokens' | 'stream'>> = {},
): ModelRequest {
  return {
    meta: {
      runId: 'run-1',
      agentId: 'agent-1',
      sessionId: 'session-1',
      role: 'host',
      phase: 'clarify',
      requestId: 'req-1',
    },
    route,
    messages,
    tools: overrides.tools ?? [],
    ...(overrides.maxOutputTokens !== undefined ? { maxOutputTokens: overrides.maxOutputTokens } : {}),
    stream: overrides.stream ?? true,
  }
}

export async function collectEvents(
  adapter: LlmAdapter,
  request: ModelRequest,
  signal?: AbortSignal,
): Promise<ModelStreamEvent[]> {
  const events: ModelStreamEvent[] = []
  for await (const event of adapter.stream(request, signal)) events.push(event)
  return events
}

export function textOf(events: ModelStreamEvent[]): string {
  return events
    .filter((event): event is Extract<ModelStreamEvent, { type: 'text.delta' }> => event.type === 'text.delta')
    .map((event) => event.text)
    .join('')
}

export function reasoningOf(events: ModelStreamEvent[]): string {
  return events
    .filter((event): event is Extract<ModelStreamEvent, { type: 'reasoning.delta' }> => event.type === 'reasoning.delta')
    .map((event) => event.text)
    .join('')
}

export function errorsOf(events: ModelStreamEvent[]): Array<Extract<ModelStreamEvent, { type: 'error' }>['error']> {
  return events
    .filter((event): event is Extract<ModelStreamEvent, { type: 'error' }> => event.type === 'error')
    .map((event) => event.error)
}

export function doneOf(events: ModelStreamEvent[]): Array<Extract<ModelStreamEvent, { type: 'done' }>> {
  return events.filter((event): event is Extract<ModelStreamEvent, { type: 'done' }> => event.type === 'done')
}

export function toolDonesOf(events: ModelStreamEvent[]): Array<Extract<ModelStreamEvent, { type: 'tool_call.done' }>> {
  return events.filter(
    (event): event is Extract<ModelStreamEvent, { type: 'tool_call.done' }> => event.type === 'tool_call.done',
  )
}
