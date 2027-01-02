import { redactSecrets, redactValue, type McpTool } from '@se-workflow/contracts'
import { ApiError } from './errors.js'

const versions = ['2025-11-25', '2025-06-18', '2025-03-26']

// A request may be answered by one JSON document or an SSE stream with notifications.
async function reply(response: Response, id: number) {
  const stream = response.headers.get('content-type')?.includes('text/event-stream')
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      size += value?.length ?? 0
      if (size > 262144) throw Error()
      buffer += decoder.decode(value, { stream: !done })
      const frames = stream ? buffer.split(/\r?\n\r?\n/) : [buffer]
      buffer = done ? '' : frames.pop()!
      for (const frame of frames) {
        const data = stream ? frame.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5)).join('\n') : frame
        if (!data) continue
        const message = JSON.parse(data)
        if (message.id !== id) continue
        if (message.jsonrpc !== '2.0' || message.error || !message.result) throw Error()
        return message.result
      }
      if (done) throw Error()
    }
  } finally {
    await reader.cancel()
  }
}

type Call = { tool: McpTool; args: Record<string, unknown>; authorized: () => boolean }
export async function mcp(url: string, serviceId: string, call?: Call, parent?: AbortSignal) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
  const timeout = AbortSignal.timeout(12000)
  const signal = parent ? AbortSignal.any([parent, timeout]) : timeout
  let sequence = 0
  async function rpc(method: string, params: object, notify = false) {
    const id = ++sequence
    const res = await fetch(url, {
      method: 'POST', headers, signal, redirect: 'error',
      body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id }), method, params }),
    })
    if (!res.ok) { await res.body?.cancel(); throw Error() }
    if (notify) { await res.body?.cancel(); return }
    const session = res.headers.get('mcp-session-id')
    if (method === 'initialize' && session) headers['Mcp-Session-Id'] = session
    return reply(res, id)
  }
  try {
    const init = await rpc('initialize', { protocolVersion: versions[0], capabilities: {}, clientInfo: { name: 'se-workflow', version: '1' } })
    if (!versions.includes(init.protocolVersion) || !init.capabilities?.tools) throw Error()
    headers['MCP-Protocol-Version'] = init.protocolVersion
    await rpc('notifications/initialized', {}, true)
    const tools: McpTool[] = []
    let cursor: string | undefined
    let pages = 0
    const seen = new Set<string>()
    do {
      if (++pages > 8) throw Error()
      const page = await rpc('tools/list', cursor ? { cursor } : {})
      for (const item of page.tools) {
        if (seen.has(item.name)) throw Error()
        seen.add(item.name)
        if (item.annotations?.readOnlyHint !== true || item.annotations?.destructiveHint === true ||
            typeof item.name !== 'string' || !/^[\w.-]{1,128}$/.test(item.name) ||
            item.inputSchema?.type !== 'object' || JSON.stringify(item.inputSchema).length > 4096) continue
        tools.push({ id: serviceId + '/' + item.name, name: item.name, description: redactSecrets(String(item.description ?? '').slice(0, 400)), inputSchema: item.inputSchema })
        if (tools.length > 64) throw Error()
      }
      cursor = page.nextCursor
    } while (cursor)
    if (!call) return { tools, output: '' }
    const current = tools.find(t => t.id === call.tool.id)
    if (!current || JSON.stringify(current) !== JSON.stringify(call.tool) || !call.authorized())
      throw new ApiError('FORBIDDEN', '工具已变化或授权已撤销，请重新连接并绑定')
    const result = await rpc('tools/call', { name: current.name, arguments: call.args })
    if (result.isError) throw new ApiError('INVALID_OPTION', 'MCP 服务执行失败，请检查工具参数')
    const text = result.content?.filter((c: { type: string }) => c.type === 'text').map((c: { text: string }) => c.text).join('\n')
    const output = result.structuredContent === undefined ? text : JSON.stringify(redactValue(result.structuredContent))
    if (typeof output !== 'string' || !output) throw Error()
    return { tools, output: redactSecrets(output).slice(0, 12000) }
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('INVALID_OPTION', 'MCP 请求失败，请检查服务地址、协议、响应大小和超时')
  } finally {
    if (headers['Mcp-Session-Id']) {
      await fetch(url, { method: 'DELETE', headers, redirect: 'error', signal: AbortSignal.timeout(1000) })
        .then(r => r.body?.cancel()).catch(() => undefined)
    }
  }
}
