import { MutationCache, QueryClient, useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { isTerminalRunStatus } from '@se-workflow/contracts'
import type {
  ActiveRunResponse,
  ApprovalView,
  ArtifactVersionView,
  ChangeSetView,
  ChangeType,
  DirectoryListing,
  InteractionView,
  ModelView,
  NodeDetailView,
  ProviderCheckResult,
  ProviderView,
  RoleTemplateView,
  RunListItem,
  RunListResponse,
  RunSnapshot,
  TaskMessageView,
  TaskView,
  TimelineResponse,
  WorkspaceView,
} from '@se-workflow/contracts'
import { ApiError, apiGet, fetchSession, isStaleError } from './api.js'
import { buildRunListQuery, buildTimelineQuery } from './queryParams.js'
import type { RunListFilters, RunListQueryParams, TimelineQueryParams } from './queryParams.js'

const enc = encodeURIComponent

// ── 接口返回的补充类型（与后端约定一致，见 .agent/NOTES-web.md） ──

export interface ProposalContentItem {
  proposalId: string
  title: string
  content: string
  recommended?: boolean
  /** 主持人建议（后端新增可选字段；旧数据可能缺失）。 */
  recommendation?: string
}

export interface ProposalContentBatch {
  batchNo: number
  state: 'open' | 'closed' | 'selected'
  items: ProposalContentItem[]
}

export interface ProposalsResponse {
  batches: ProposalContentBatch[]
}

export interface ArtifactContentResponse {
  version: ArtifactVersionView
  content: string
}

export interface ChangeFileDetail {
  fileId: string
  path: string
  changeType: ChangeType | string
  diff?: string
  oldContent?: string
  newContent?: string
  missingReason?: string
  binary?: boolean
  truncated?: boolean
}

export interface ChangeDetailResponse {
  changeSet: ChangeSetView
  file?: ChangeFileDetail
}

export interface InteractionsResponse {
  items: InteractionView[]
}

export interface ApprovalsResponse {
  items: ApprovalView[]
}

export interface TaskMessagesResponse {
  items: TaskMessageView[]
}

export interface TasksResponse {
  items: TaskView[]
}

export interface ArtifactsResponse {
  items: ArtifactVersionView[]
}

export interface ChangesResponse {
  items: ChangeSetView[]
}

/** 只读工作区文件预览（GET /runs/:r/files/preview，live 运行可用；历史回放不读取当前工作区文件）。 */
export interface FilePreviewResponse {
  path: string
  content: string
  lineCount: number
  startLine: number
  endLine: number
  truncated: boolean
  hash?: string
}

// ── Query Keys：包含 runId / asOfSeq(atSeq) / attemptId / 筛选条件，避免实时与历史互相污染 ──

export const qk = {
  session: ['session'] as const,
  activeRun: ['activeRun'] as const,
  workspaces: ['workspaces'] as const,
  directory: (path: string) => ['directory', path] as const,
  run: (runId: string) => ['run', runId] as const,
  snapshot: (runId: string) => ['run', runId, 'snapshot'] as const,
  interactions: (runId: string) => ['run', runId, 'interactions'] as const,
  node: (runId: string, nodeId: string, attemptId: string, atSeq?: number) =>
    ['run', runId, 'node', nodeId, attemptId, atSeq ?? 'live'] as const,
  proposals: (runId: string, atSeq?: number) => ['run', runId, 'proposals', atSeq ?? 'live'] as const,
  filePreview: (runId: string, path: string, startLine?: number, endLine?: number) =>
    ['run', runId, 'filePreview', path, startLine ?? 0, endLine ?? 0] as const,
  tasks: (runId: string, atSeq?: number) => ['run', runId, 'tasks', atSeq ?? 'live'] as const,
  taskMessages: (runId: string, taskId: string, atSeq?: number) =>
    ['run', runId, 'taskMessages', taskId, atSeq ?? 'live'] as const,
  artifacts: (runId: string, atSeq?: number) => ['run', runId, 'artifacts', atSeq ?? 'live'] as const,
  artifact: (runId: string, artifactId: string, versionId: string, atSeq?: number) =>
    ['run', runId, 'artifact', artifactId, versionId, atSeq ?? 'live'] as const,
  changes: (runId: string, atSeq?: number) => ['run', runId, 'changes', atSeq ?? 'live'] as const,
  change: (runId: string, changeSetId: string, fileId: string | undefined, atSeq?: number) =>
    ['run', runId, 'change', changeSetId, fileId ?? 'list', atSeq ?? 'live'] as const,
  approvals: (runId?: string, state?: string) => ['approvals', runId ?? 'all', state ?? 'all'] as const,
  historyList: (params: RunListQueryParams) => ['historyList', params] as const,
  historySnapshot: (runId: string, atSeq?: number) => ['history', runId, 'snapshot', atSeq ?? 'latest'] as const,
  historyTimeline: (runId: string, params: TimelineQueryParams) => ['history', runId, 'timeline', params] as const,
  roles: ['roles'] as const,
  providers: ['providers'] as const,
  models: ['models'] as const,
}

/** 查询重试：仅网络错误、5xx 与 429 重试一次；4xx 立即失败，避免无意义等待。 */
export function retryQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1) return false
  if (error instanceof ApiError) {
    return error.status === 0 || error.status === 429 || error.status >= 500
  }
  return true
}

/** 创建 QueryClient：查询默认重试一次；写操作遇 STALE_* 时自动重新拉取快照（失效所有活动查询）。 */
export function createQueryClient(): QueryClient {
  let client!: QueryClient
  client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: retryQuery,
        retryDelay: 350,
        staleTime: 3_000,
        refetchOnWindowFocus: true,
      },
      mutations: {
        retry: 0,
      },
    },
    mutationCache: new MutationCache({
      onError: (error) => {
        if (isStaleError(error)) {
          void client.invalidateQueries()
        }
      },
    }),
  })
  return client
}

// ── 基础查询 ──

export function useSessionQuery() {
  return useQuery({
    queryKey: qk.session,
    queryFn: fetchSession,
    staleTime: Infinity,
    retry: 1,
    retryDelay: 400,
    refetchOnWindowFocus: false,
  })
}

export function useActiveRun() {
  return useQuery({
    queryKey: qk.activeRun,
    queryFn: () => apiGet<ActiveRunResponse>('/runs/active'),
    retry: retryQuery,
    staleTime: 2_000,
    refetchInterval: 20_000,
  })
}

export function useWorkspaces() {
  return useQuery({
    queryKey: qk.workspaces,
    queryFn: () => apiGet<{ items: WorkspaceView[] }>('/workspaces').then((res) => res.items ?? []),
    retry: retryQuery,
    staleTime: 5_000,
  })
}

export function useDirectoryListing(path: string, enabled: boolean) {
  return useQuery({
    queryKey: qk.directory(path),
    queryFn: () => apiGet<DirectoryListing>('/directories', { path }),
    enabled: enabled && path.trim().length > 0,
    retry: false,
    staleTime: 5_000,
  })
}

export function useRunSnapshot(runId: string) {
  return useQuery({
    queryKey: qk.snapshot(runId),
    queryFn: () => apiGet<RunSnapshot>(`/runs/${enc(runId)}`),
    enabled: Boolean(runId),
    retry: retryQuery,
    // SSE 为主；轮询仅作断线/漏事件兜底。运行终态后停止轮询（并关闭 SSE）。
    refetchInterval: (query) => {
      const data = query.state.data as RunSnapshot | undefined
      if (data && isTerminalRunStatus(data.status)) return false
      return 20_000
    },
  })
}

export function useInteractions(runId: string, enabled = true) {
  return useQuery({
    queryKey: qk.interactions(runId),
    queryFn: () => apiGet<InteractionsResponse>(`/runs/${enc(runId)}/interactions`).then((res) => res.items ?? []),
    enabled: enabled && Boolean(runId),
    retry: retryQuery,
    staleTime: 2_000,
  })
}

export interface NodeDetailArgs {
  runId: string
  nodeId: string | null | undefined
  attemptId: string | null | undefined
  atSeq?: number
}

export function useNodeDetail({ runId, nodeId, attemptId, atSeq }: NodeDetailArgs) {
  return useQuery({
    queryKey: qk.node(runId, nodeId ?? '', attemptId ?? '', atSeq),
    queryFn: () =>
      apiGet<NodeDetailView>(`/runs/${enc(runId)}/nodes/${enc(nodeId ?? '')}`, {
        attemptId: attemptId ?? undefined,
        atSeq,
      }),
    enabled: Boolean(runId && nodeId && attemptId),
    retry: retryQuery,
    staleTime: 1_000,
    // 同一节点切换尝试时保留上一份详情，避免短暂卸载对话/工具区（流式或测试中造成闪烁）；
    // 切换到其他节点/运行/历史序号时不复用旧节点详情。
    placeholderData: (previousData, previousQuery) => {
      if (!previousData || !previousQuery) return undefined
      const key = previousQuery.queryKey
      if (key[0] !== 'run' || key[1] !== runId || key[3] !== (nodeId ?? '')) return undefined
      if (key[5] !== (atSeq ?? 'live')) return undefined
      return previousData
    },
  })
}

export function useProposals(runId: string, enabled = true, atSeq?: number) {
  return useQuery({
    queryKey: qk.proposals(runId, atSeq),
    queryFn: () => apiGet<ProposalsResponse>(`/runs/${enc(runId)}/proposals`, { atSeq }),
    enabled: enabled && Boolean(runId),
    retry: retryQuery,
    staleTime: 10_000,
  })
}

/**
 * 只读预览工作区文件（运行页 live 模式）。
 * 历史回放不得调用此接口：调用方必须传 enabled=false（或根本不用这个 hook）。
 */
export function useFilePreview(
  runId: string,
  path: string | null | undefined,
  startLine?: number,
  endLine?: number,
  enabled = true,
) {
  const trimmed = (path ?? '').trim()
  return useQuery({
    queryKey: qk.filePreview(runId, trimmed, startLine, endLine),
    queryFn: () =>
      apiGet<FilePreviewResponse>(`/runs/${enc(runId)}/files/preview`, {
        path: trimmed,
        startLine,
        endLine,
      }),
    enabled: enabled && Boolean(runId) && trimmed.length > 0,
    retry: retryQuery,
    staleTime: 5_000,
  })
}

export function useTasks(runId: string, atSeq?: number, enabled = true) {
  return useQuery({
    queryKey: qk.tasks(runId, atSeq),
    queryFn: () => apiGet<TasksResponse>(`/runs/${enc(runId)}/tasks`, { atSeq }).then((res) => res.items ?? []),
    enabled: enabled && Boolean(runId),
    retry: retryQuery,
    staleTime: 2_000,
  })
}

export function useTaskMessages(runId: string, taskId: string | null | undefined, atSeq?: number) {
  return useQuery({
    queryKey: qk.taskMessages(runId, taskId ?? '', atSeq),
    queryFn: () =>
      apiGet<TaskMessagesResponse>(`/runs/${enc(runId)}/tasks/${enc(taskId ?? '')}/messages`, { atSeq }).then(
        (res) => res.items ?? [],
      ),
    enabled: Boolean(runId && taskId),
    retry: retryQuery,
    staleTime: 2_000,
  })
}

export function useArtifactsList(runId: string, enabled = true) {
  return useQuery({
    queryKey: qk.artifacts(runId),
    queryFn: () => apiGet<ArtifactsResponse>(`/runs/${enc(runId)}/artifacts`).then((res) => res.items ?? []),
    enabled: enabled && Boolean(runId),
    retry: retryQuery,
    staleTime: 5_000,
  })
}

export function useArtifactContent(
  runId: string,
  artifactId: string | null | undefined,
  versionId: string | null | undefined,
  atSeq?: number,
) {
  return useQuery({
    queryKey: qk.artifact(runId, artifactId ?? '', versionId ?? '', atSeq),
    queryFn: () =>
      apiGet<ArtifactContentResponse>(
        `/runs/${enc(runId)}/artifacts/${enc(artifactId ?? '')}/versions/${enc(versionId ?? '')}`,
        { atSeq },
      ),
    enabled: Boolean(runId && artifactId && versionId),
    retry: retryQuery,
    staleTime: 30_000,
  })
}

export function useChanges(runId: string, atSeq?: number, enabled = true) {
  return useQuery({
    queryKey: qk.changes(runId, atSeq),
    queryFn: () => apiGet<ChangesResponse>(`/runs/${enc(runId)}/changes`, { atSeq }).then((res) => res.items ?? []),
    enabled: enabled && Boolean(runId),
    retry: retryQuery,
    staleTime: 5_000,
  })
}

export function useChangeDetail(
  runId: string,
  changeSetId: string | null | undefined,
  fileId: string | null | undefined,
  atSeq?: number,
) {
  return useQuery({
    queryKey: qk.change(runId, changeSetId ?? '', fileId ?? undefined, atSeq),
    queryFn: () =>
      apiGet<ChangeDetailResponse>(`/runs/${enc(runId)}/changes/${enc(changeSetId ?? '')}`, {
        fileId: fileId ?? undefined,
        atSeq,
      }),
    enabled: Boolean(runId && changeSetId && fileId),
    retry: retryQuery,
    staleTime: 10_000,
  })
}

export function useApprovals(opts?: { runId?: string; state?: string; enabled?: boolean }) {
  const runId = opts?.runId
  const state = opts?.state
  return useQuery({
    queryKey: qk.approvals(runId, state),
    queryFn: () =>
      apiGet<ApprovalsResponse>('/approvals', { runId, state }).then((res) => res.items ?? []),
    enabled: opts?.enabled ?? true,
    retry: retryQuery,
    staleTime: 2_000,
    refetchInterval: 15_000,
  })
}

// ── 历史列表 ──

export function buildHistoryListParams(filters: RunListFilters): RunListQueryParams {
  return buildRunListQuery(filters)
}

export function useRunHistoryList(filters: RunListFilters, enabled = true) {
  const params = buildRunListQuery(filters)
  return useQuery({
    queryKey: qk.historyList(params),
    queryFn: () => apiGet<RunListResponse>('/runs', params),
    enabled,
    retry: retryQuery,
    // 游标分页数据随时间变化：翻页/清空筛选时重新查询，不使用旧的游标页缓存。
    staleTime: 0,
    placeholderData: (previous) => previous,
  })
}

// ── 历史详情 ──

export function useHistorySnapshot(runId: string, atSeq?: number) {
  return useQuery({
    queryKey: qk.historySnapshot(runId, atSeq),
    queryFn: () => apiGet<RunSnapshot>(`/runs/${enc(runId)}/history`, { atSeq }),
    enabled: Boolean(runId),
    retry: retryQuery,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })
}

export function useHistoryTimeline(
  runId: string,
  params: {
    throughSeq: number | undefined
    /** 初始窗口起点（以目标序号为锚点回看 40 条，目标始终落在首批内）；后续“加载更多”使用服务端 nextAfterSeq。 */
    afterSeq?: number
    nodeId?: string
    agentId?: string
    kind?: string
    limit?: number
  },
  enabled = true,
) {
  const throughSeq = params.throughSeq
  const initialAfterSeq =
    typeof params.afterSeq === 'number' && Number.isFinite(params.afterSeq) && params.afterSeq > 0
      ? Math.floor(params.afterSeq)
      : undefined
  const queryParamsKey = buildTimelineQuery({
    throughSeq: throughSeq ?? 0,
    nodeId: params.nodeId,
    agentId: params.agentId,
    kind: params.kind,
    limit: params.limit,
  })
  return useInfiniteQuery({
    queryKey: qk.historyTimeline(runId, {
      throughSeq: throughSeq ?? 0,
      afterSeq: initialAfterSeq,
      nodeId: params.nodeId,
      agentId: params.agentId,
      kind: params.kind,
      limit: params.limit,
    }),
    queryFn: ({ pageParam }) =>
      apiGet<TimelineResponse>(`/runs/${enc(runId)}/history/timeline`, {
        ...queryParamsKey,
        afterSeq: pageParam ?? undefined,
      }),
    initialPageParam: initialAfterSeq as number | undefined,
    getNextPageParam: (lastPage) => (lastPage?.hasMore ? lastPage.nextAfterSeq : undefined),
    enabled: enabled && Boolean(runId) && typeof throughSeq === 'number' && Number.isFinite(throughSeq),
    retry: retryQuery,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })
}

/**
 * 历史时间线向前（更早事件）分页：初始 beforeSeq 为已加载窗口起点，按服务端 nextBeforeSeq 继续取更早的 limit 条。
 * 与 useHistoryTimeline（向后/更新事件）配合，保证默认最新视图与深 atSeq 定位都能前后步进。
 */
export function useHistoryTimelineOlder(
  runId: string,
  params: {
    throughSeq: number | undefined
    beforeSeq?: number
    nodeId?: string
    agentId?: string
    kind?: string
    limit?: number
  },
  enabled = true,
) {
  const throughSeq = params.throughSeq
  const beforeSeq =
    typeof params.beforeSeq === 'number' && Number.isFinite(params.beforeSeq) && params.beforeSeq > 1
      ? Math.floor(params.beforeSeq)
      : undefined
  const baseQuery = buildTimelineQuery({
    throughSeq: throughSeq ?? 0,
    nodeId: params.nodeId,
    agentId: params.agentId,
    kind: params.kind,
    limit: params.limit,
  })
  return useInfiniteQuery({
    queryKey: ['history', runId, 'timelineOlder', {
      throughSeq: throughSeq ?? 0,
      beforeSeq,
      nodeId: params.nodeId,
      agentId: params.agentId,
      kind: params.kind,
      limit: params.limit,
    }],
    queryFn: ({ pageParam }) =>
      apiGet<TimelineResponse>(`/runs/${enc(runId)}/history/timeline`, {
        ...baseQuery,
        beforeSeq: pageParam ?? undefined,
      }),
    initialPageParam: beforeSeq as number | undefined,
    getNextPageParam: (lastPage) => (lastPage?.hasMoreBefore ? lastPage.nextBeforeSeq : undefined),
    enabled:
      enabled && Boolean(runId) && typeof throughSeq === 'number' && Number.isFinite(throughSeq) && beforeSeq != null,
    retry: retryQuery,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
  })
}

// ── 设置 ──

export function useRoles() {
  return useQuery({
    queryKey: qk.roles,
    queryFn: () => apiGet<{ items: RoleTemplateView[] }>('/roles').then((res) => res.items ?? []),
    retry: retryQuery,
    staleTime: 10_000,
  })
}

export function useProviders() {
  return useQuery({
    queryKey: qk.providers,
    queryFn: () => apiGet<{ items: ProviderView[] }>('/providers').then((res) => res.items ?? []),
    retry: retryQuery,
    staleTime: 10_000,
  })
}

export function useModels() {
  return useQuery({
    queryKey: qk.models,
    queryFn: () => apiGet<{ items: ModelView[] }>('/models').then((res) => res.items ?? []),
    retry: retryQuery,
    staleTime: 10_000,
  })
}

export type {
  ActiveRunResponse,
  ApprovalView,
  ArtifactVersionView,
  ChangeSetView,
  NodeDetailView,
  ProviderCheckResult,
  RunListItem,
  RunSnapshot,
  TimelineResponse,
  WorkspaceView,
}
