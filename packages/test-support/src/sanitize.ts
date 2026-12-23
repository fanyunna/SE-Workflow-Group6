import { redactSecret, redactSecrets } from '@se-workflow/llm'

/**
 * 测试/诊断文本脱敏辅助：先精确替换调用方给出的密钥（长度 ≥ 4），
 * 再套用 llm 包的通用模式（sk-*、Bearer、api_key=、私钥块等）。
 * 用于快照、错误信息与日志断言前的清洗；不用于业务代码。
 */
export function sanitize(text: string, secrets: readonly string[] = []): string {
  let out = typeof text === 'string' ? text : String(text)
  for (const secret of secrets) out = redactSecret(out, secret)
  return redactSecrets(out)
}

/** 脱敏后压缩空白并限长（便于断言失败时输出可读片段）。 */
export function sanitizePreview(text: string, secrets: readonly string[] = [], max = 600): string {
  const clean = sanitize(text, secrets).replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, Math.max(0, max - 1))}…`
}
