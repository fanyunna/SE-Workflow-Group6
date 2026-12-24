import type { ModelProtocol } from '@se-workflow/contracts'

const ROUTE_SUFFIX: Record<ModelProtocol, string> = {
  chat_completions: '/chat/completions',
  responses: '/responses',
}

/**
 * 拼接协议路由地址。
 *
 * 约定（见 docs/reference/providers.md）：
 * - baseUrl 保留用户填写的路径前缀（如 `https://host/v1`），只在其后追加 `/chat/completions` 或 `/responses`；
 * - 绝不额外追加 `/v1`，因此不会出现 `/v1/v1/...` 之类重复版本段；
 * - 末尾多余斜杠会被规范化掉；
 * - 若 baseUrl 已经以目标后缀结尾则原样返回（幂等，避免重复追加）。
 */
export function joinRouteUrl(baseUrl: string, protocol: ModelProtocol): string {
  const raw = typeof baseUrl === 'string' ? baseUrl.trim() : ''
  const suffix = ROUTE_SUFFIX[protocol]
  if (raw === '') throw new Error('模型路由缺少 baseUrl')
  const base = raw.replace(/\/+$/, '')
  if (base.endsWith(suffix)) return base
  return `${base}${suffix}`
}

/** 校验路由地址是否为 http/https 的完整 URL；返回中文原因，合法时返回 undefined。 */
export function validateRouteUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '仅支持 http/https 地址'
    }
    return undefined
  } catch {
    return '不是合法的 URL'
  }
}
