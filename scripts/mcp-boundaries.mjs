// Classroom example. No file access, credentials or upstream calls.
import { createServer } from 'node:http'

const port = 8765
const tool = {
  name: 'boundary_values',
  description: '为闭区间整数输入生成边界值及两侧相邻值。min 和 max 为安全整数。',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: {
    type: 'object', properties: { min: { type: 'integer' }, max: { type: 'integer' } },
    required: ['min', 'max'], additionalProperties: false,
  },
}
createServer(async (req, res) => {
  if (req.headers.host !== '127.0.0.1:' + port || req.headers.origin || req.url !== '/mcp') return res.writeHead(403).end()
  if (req.method !== 'POST') return res.writeHead(405).end()
  try {
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 16384) return res.writeHead(413).end()
    }
    const { method, id, params } = JSON.parse(body)
    if (id === undefined) return res.writeHead(202).end()
    let result
    if (method === 'initialize') result = {
      protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'boundary-example', version: '1' },
    }
    if (method === 'tools/list') result = { tools: [tool] }
    if (method === 'tools/call' && params.name === tool.name) {
      const { min, max } = params.arguments
      const valid = Number.isSafeInteger(min) && Number.isSafeInteger(max) && min <= max &&
        Number.isSafeInteger(min - 1) && Number.isSafeInteger(max + 1) && Object.keys(params.arguments).length === 2
      const values = valid ? [...new Set([min - 1, min, min + 1, max - 1, max, max + 1])].sort((a,b) => a-b) : []
      const text = valid ? JSON.stringify(values.map(value => ({ value, accepted: value >= min && value <= max }))) : '请检查整数上下界'
      result = { content: [{ type: 'text', text }], isError: !valid }
    }
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }) }))
  } catch { res.writeHead(400).end() }
}).listen(port, '127.0.0.1', () => console.log('MCP http://127.0.0.1:8765/mcp'))
