import type { ModelRoute } from '@se-workflow/contracts'

/**
 * 凭据引用解析。
 *
 * 约定：只识别 `env:VAR` 形式，从 `process.env`（或测试注入的 env）读取；
 * 不读取文件、URL、配置中心等其他形式，避免适配器隐式访问用户目录或网络。
 */
export function resolveCredential(
  ref: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  if (typeof ref !== 'string') return undefined
  if (!ref.startsWith('env:')) return undefined
  const name = ref.slice('env:'.length).trim()
  if (name === '') return undefined
  const value = env[name]
  if (typeof value !== 'string') return undefined
  return value.trim() === '' ? undefined : value
}

/**
 * 解析一次模型请求要用的密钥：
 * 优先使用服务端已解析并透传的 `route.apiKey`，否则按 `route.credentialRef` 读取 `env:VAR`。
 * 返回值只用于请求头与错误脱敏，不写入日志、事件或错误消息。
 */
export function resolveRouteApiKey(
  route: Pick<ModelRoute, 'apiKey' | 'credentialRef'>,
  env?: Record<string, string | undefined>,
): string | undefined {
  if (typeof route.apiKey === 'string' && route.apiKey.trim() !== '') return route.apiKey
  return resolveCredential(route.credentialRef, env)
}
