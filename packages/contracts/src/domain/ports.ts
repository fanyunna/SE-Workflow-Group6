import type { EventEnvelope } from './events.js'
import type { ModelRef, RunConfig } from './common.js'
import type { RunStatus, Phase } from './status.js'

/** 只读运行记录（历史查询与投影输入）。 */
export interface RunRecord {
  runId: string
  title: string
  workspaceId: string
  workspaceLabel: string
  idea: string
  status: RunStatus
  phase: Phase
  version: number
  startedAt: string
  endedAt: string | null
  stopReason: string | null
  lastSeq: number
  finalSeq: number | null
  lastChangeSetId: string | null
  maxRounds: number
  modelRef: ModelRef
  config: RunConfig
  activeMs: number
}

/**
 * 历史读取端口：只有只读查询与内容对象读取，不装配任务投递、模型、命令或实时目录。
 */
export interface HistorySource {
  getRun(runId: string): RunRecord | null
  listRuns(trashed?: boolean): RunRecord[]
  listEvents(runId: string): EventEnvelope[]
  getObjectText(ref: string): string | null
}
