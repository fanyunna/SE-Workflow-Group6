const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN ([A-Z ]*PRIVATE KEY-----)[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----)/g, '-----BEGIN $1[REDACTED]$2'],
  [/\b(sk|pk|rk)-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]'],
  [/\b(Bearer)\s+[A-Za-z0-9._~+/-]{8,}=*/gi, '$1 [REDACTED]'],
  [/\b((?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH)[A-Z0-9_]*)\s*([=:])\s*([^\s'"]+)/gi, '$1$2[REDACTED]'],
  [/\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{10,}\b/g, '[REDACTED_TOKEN]'],
  [/\bAKIA[0-9A-Z]{12,}\b/g, '[REDACTED_KEY]'],
]

const SECRET_KEY_RE = /(api[_-]?key|token|secret|password|passwd|credential|authorization|cookie|private[_-]?key)/i

/** 服务端先脱敏再投影/写日志；用于命令、消息、工具输出与错误信息。 */
export function redactSecrets(text: string): string {
  let out = text
  for (const [re, replacement] of SECRET_PATTERNS) {
    out = out.replace(re, replacement)
  }
  return out
}

/** 递归脱敏对象中的敏感键值与字符串里的密钥模式。 */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[深度截断]'
  if (typeof value === 'string') return redactSecrets(value)
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1))
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = '[REDACTED]'
      } else {
        out[k] = redactValue(v, depth + 1)
      }
    }
    return out
  }
  return String(value)
}
