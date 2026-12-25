import type { EventEnvelope, HistorySource, RunRecord } from '@se-workflow/contracts'
import type { Store } from '@se-workflow/storage'

/**
 * 历史读取端口实现：只读 SQLite 运行摘要/事件与内容对象；
 * 不构造 Runtime、工具注册表、调度器或任何写入口。
 */
export function createHistorySource(store: Store): HistorySource {
  return {
    getRun(runId: string): RunRecord | null {
      return store.getRun(runId)
    },
    listRuns(trashed): RunRecord[] {
      return store.listHistoryRuns(trashed)
    },
    listEvents(runId: string): EventEnvelope[] {
      return store.getAllEvents(runId)
    },
    getObjectText(ref: string): string | null {
      return store.getObjectText(ref)
    },
  }
}
