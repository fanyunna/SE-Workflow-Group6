/**
 * 工具事件与错误预览的脱敏/限长辅助。
 *
 * 事件 payload 的 preview 字段（events.ts 中 `preview = z.string().max(600)`）只能放公开摘要：
 * - 参数预览按 JSON 结构把敏感键的值替换为 `***`（apiKey/token/secret/password/credential 等），
 *   再对文本应用的常见密钥模式做二次脱敏；
 * - 超长参数与结果截断到 600 字符（含省略号）；
 * - 错误消息进入事件前同样脱敏并限长，避免把文件/命令输出或密钥写进公开事件。
 *
 * core 不依赖 @se-workflow/llm，因此这里保留一份独立的模式实现；规则与 llm 的错误脱敏保持一致。
 */

export const PREVIEW_LIMIT = 600

/** 敏感键名：这些字段的值一律替换为 ***（不区分大小写）。 */
const SENSITIVE_KEY_RE =
  /(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|secret|password|passwd|pwd|authorization|cookie|credential|private[_-]?key|access[_-]?key|session[_-]?key|bearer|^token$)/i

/** 文本内的常见密钥/令牌模式（不依赖具体 key 值）。 */
const TEXT_SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[私钥已脱敏]'],
  [/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-***'],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, 'Bearer ***'],
  [
    /\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|secret|password|passwd|authorization|credential)\b(\s*["']?\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{6,}/gi,
    '$1$2***',
  ],
  // 通用大写环境变量/键值（如 TOKEN=...、API_KEY=...、PASSWORD=...）
  [/\b((?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)[A-Z0-9_]*)\s*([=:])\s*([^\s'"]+)/gi, '$1$2***'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '$1_***'],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, 'xox-***'],
]

/** 压成单行并限长（默认 600）；超长时保留开头并追加省略号，结果长度恰为 max。 */
export function clipPreview(text: string, max: number = PREVIEW_LIMIT): string {
  const clean = (typeof text === 'string' ? text : String(text)).replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  if (max <= 1) return clean.slice(0, Math.max(0, max))
  return `${clean.slice(0, max - 1)}…`
}

/** 对任意文本做通用密钥模式脱敏。 */
export function redactSensitiveText(text: string): string {
  let out = typeof text === 'string' ? text : String(text)
  for (const [pattern, replacement] of TEXT_SECRET_PATTERNS) out = out.replace(pattern, replacement)
  return out
}

/** 脱敏 + 压行 + 限长，供事件 preview / errorMessage 使用。 */
export function sanitizePreview(text: string, max: number = PREVIEW_LIMIT): string {
  return clipPreview(redactSensitiveText(typeof text === 'string' ? text : String(text)), max)
}

function maskValue(value: unknown, depth: number): unknown {
  if (depth > 8) return '[嵌套过深已省略]'
  if (Array.isArray(value)) return value.map((item) => maskValue(item, depth + 1))
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) out[key] = '***'
      else out[key] = maskValue(val, depth + 1)
    }
    return out
  }
  return value
}

/**
 * 对工具参数做脱敏（JSON 感知）：
 * - 能解析为 JSON 对象/数组时，敏感键的值替换为 `***`，再对序列化文本套用模式脱敏；
 * - 非 JSON 或解析失败时，按原始文本做模式脱敏。
 * 不截断（由 makeArgumentsPreview 负责限长），便于测试单独验证脱敏结果。
 */
export function redactArguments(argumentsText: string): string {
  const raw = typeof argumentsText === 'string' ? argumentsText : ''
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object') {
      return redactSensitiveText(JSON.stringify(maskValue(parsed, 0)))
    }
  } catch {
    // 非 JSON：按文本脱敏
  }
  return redactSensitiveText(raw)
}

/** 工具参数预览：脱敏后压行并截断到 max（默认 600）。 */
export function makeArgumentsPreview(argumentsText: string, max: number = PREVIEW_LIMIT): string {
  return clipPreview(redactArguments(argumentsText), max)
}
