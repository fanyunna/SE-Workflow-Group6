/** 运行时值收窄小工具：协议响应是外部不可信数据，所有字段读取都先收窄再使用。 */

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

/** 供应商未给调用 id 时的稳定兜底值（同一响应内按 index 唯一）。 */
export function fallbackCallId(index: number): string {
  return `call_${index}`
}

/**
 * 读取 ModelMessage.private 中的推理回传字段。
 * 约定的键是 `reasoningContent`；同时兼容下划线风格 `reasoning_content`，便于跨适配器复用。
 * 只接受字符串，其余类型一律忽略，避免把任意私有对象回传给供应商。
 */
export function readPrivateReasoning(privateFields: Record<string, unknown> | undefined): string | undefined {
  if (!privateFields) return undefined
  const camel = privateFields.reasoningContent
  if (typeof camel === 'string') return camel
  const snake = privateFields.reasoning_content
  if (typeof snake === 'string') return snake
  return undefined
}
