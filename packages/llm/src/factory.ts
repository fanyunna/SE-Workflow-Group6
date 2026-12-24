import type { LlmAdapter, ModelRoute } from '@se-workflow/contracts'
import { ChatCompletionsAdapter } from './chat.js'
import { ResponsesAdapter } from './responses.js'
import type { AdapterOptions } from './transport.js'

/**
 * 按路由协议创建对应适配器。
 *
 * 说明：这里只根据 `route.protocol` 选择实现；每次 `stream(request)` 实际使用 `request.route`
 * 里的 baseUrl / modelId / 凭据 / thinking / timeoutSec，因此同一适配器实例也可服务同一协议的
 * 不同路由。未识别的协议属于装配错误，直接抛出（不进入模型调用）。
 */
export function createLlmAdapter(route: ModelRoute, options: AdapterOptions = {}): LlmAdapter {
  switch (route.protocol) {
    case 'chat_completions':
      return new ChatCompletionsAdapter(options)
    case 'responses':
      return new ResponsesAdapter(options)
    default: {
      const protocol = (route as { protocol?: unknown }).protocol
      throw new Error(`不支持的模型协议：${String(protocol)}`)
    }
  }
}
