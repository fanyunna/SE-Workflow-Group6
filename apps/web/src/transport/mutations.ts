import { useMutation, useQueryClient } from '@tanstack/react-query'
import type {
  ApprovalDecision,
  ApprovalDecisionView,
  ApprovalView,
  InteractionKind,
  ModelDeleteRequest,
  ModelView,
  Phase,
  PickDirectoryResult,
  ProviderCheckResult,
  ProviderView,
  RoleTemplateView,
  RunSnapshot,
  RunStatus,
  ShellPolicy,
  ShellPolicyView,
  WorkspaceView,
} from '@se-workflow/contracts'
import { ApiError, apiPatch, apiPost, apiPut, apiRequest } from './api.js'
import { qk } from './queries.js'

const enc = encodeURIComponent

/**
 * 后端写操作响应在成功对象外可能包一层键名（如 { workspace } / { role } / { provider } / { model } / { result }）
 * 并附带 requestId；这里同时兼容“裸对象”和“包装对象”，避免与提示词约定/实际实现差异导致取值失败。
 */
function unwrapKey<T>(res: unknown, key: string): T {
  if (res && typeof res === 'object' && key in (res as Record<string, unknown>)) {
    return (res as Record<string, unknown>)[key] as T
  }
  return res as T
}

// ── 表单回答 ──

export interface AnswerVars {
  interactionId: string
  kind: InteractionKind
  expectedVersion: number
  payload: Record<string, unknown>
}

export interface AnswerResult {
  interactionId: string
  state: string
  decisionId?: string
}

/** 提交一次性表单回答；expectedVersion 取 interaction.version，防止旧回答落到新对象。 */
export function useAnswerInteraction(runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: AnswerVars) =>
      apiPost<AnswerResult>(
        `/runs/${enc(runId)}/interactions/${enc(vars.interactionId)}/answers`,
        { kind: vars.kind, expectedVersion: vars.expectedVersion, payload: vars.payload },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.run(runId) })
      void qc.invalidateQueries({ queryKey: qk.interactions(runId) })
      void qc.invalidateQueries({ queryKey: qk.activeRun })
    },
  })
}

// ── 审批 ──

export interface ApprovalDecisionVars {
  approval: ApprovalView
  decision: ApprovalDecision
  reason?: string
}

export function useApprovalDecision() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: ApprovalDecisionVars) =>
      apiPost<ApprovalDecisionView>(`/approvals/${enc(vars.approval.approvalId)}/decisions`, {
        decision: vars.decision,
        ...(vars.reason ? { reason: vars.reason } : {}),
      }),
    onSuccess: (_data, vars) => {
      void qc.invalidateQueries({ queryKey: ['approvals'] })
      void qc.invalidateQueries({ queryKey: qk.activeRun })
      if (vars.approval.runId) {
        void qc.invalidateQueries({ queryKey: qk.run(vars.approval.runId) })
      } else {
        void qc.invalidateQueries({ queryKey: ['run'] })
      }
      if (vars.approval.kind === 'init') {
        // Git 初始化审批通过后会执行 git init 并更新工作区状态；刷新工作区列表。
        void qc.invalidateQueries({ queryKey: qk.workspaces })
      }
    },
    onError: (_error, vars) => {
      // 失败也可能已改变审批/工作区状态（例如 git init 失败后审批变为 consumed）：重新拉取以免界面停留在旧卡片。
      void qc.invalidateQueries({ queryKey: ['approvals'] })
      if (vars.approval.kind === 'init') void qc.invalidateQueries({ queryKey: qk.workspaces })
    },
  })
}

// ── 运行级 Shell 策略与生命周期 ──

export function useShellPolicy(runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (policy: ShellPolicy) =>
      apiPut<ShellPolicyView>(`/runs/${enc(runId)}/shell-policy`, { policy }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.run(runId) })
      void qc.invalidateQueries({ queryKey: ['approvals'] })
      void qc.invalidateQueries({ queryKey: qk.activeRun })
    },
  })
}

export type LifecycleAction = 'pause' | 'resume' | 'cancel'

export interface LifecycleVars {
  action: LifecycleAction
  expectedVersion: number
  reason?: string
}

export interface LifecycleResult {
  runId: string
  status: RunStatus
  phase: Phase
  version: number
}

export function useRunLifecycle(runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: LifecycleVars) =>
      apiPost<LifecycleResult>(`/runs/${enc(runId)}/${vars.action}`, {
        expectedVersion: vars.expectedVersion,
        ...(vars.reason ? { reason: vars.reason } : {}),
      }),
    onSuccess: (res) => {
      // 先写入过渡态（pausing / cancelling 等），避免旧状态按钮可重复点击；随后以服务端快照为准。
      qc.setQueryData<RunSnapshot>(qk.snapshot(runId), (old) =>
        old ? { ...old, status: res.status, phase: res.phase, version: res.version } : old,
      )
      void qc.invalidateQueries({ queryKey: qk.snapshot(runId) })
      void qc.invalidateQueries({ queryKey: qk.activeRun })
      void qc.invalidateQueries({ queryKey: ['approvals'] })
    },
    onError: () => {
      // 版本冲突/运行已变化时对齐最新快照，避免用旧版本重复提交。
      void qc.invalidateQueries({ queryKey: qk.snapshot(runId) })
      void qc.invalidateQueries({ queryKey: qk.activeRun })
    },
  })
}

/**
 * 停止命令接口参数：后端为 `POST /runs/:r/commands/:c/stop`，必须同时提供 runId 与 commandId。
 * 导出纯函数便于校验与测试：任一为空/空白时抛出 VALIDATION_ERROR，不发起请求。
 */
export function buildStopCommandPath(runId: string, commandId: string): string {
  const r = runId.trim()
  const c = commandId.trim()
  if (!r || !c) {
    throw new ApiError({
      code: 'VALIDATION_ERROR',
      message: '停止命令需要同时提供 runId 与 commandId，已取消提交。',
      status: 400,
      requestId: '-',
    })
  }
  return `/runs/${enc(r)}/commands/${enc(c)}/stop`
}

export function useStopCommand(runId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (commandId: string) =>
      apiPost<{ commandId: string; state: string }>(buildStopCommandPath(runId, commandId), {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.snapshot(runId) })
      void qc.invalidateQueries({ queryKey: ['approvals'] })
      void qc.invalidateQueries({ queryKey: qk.activeRun })
    },
    onError: () => {
      // 命令可能已结束/已被停止：失败后也刷新快照与审批，避免界面停留在过期状态。
      void qc.invalidateQueries({ queryKey: qk.snapshot(runId) })
      void qc.invalidateQueries({ queryKey: ['approvals'] })
    },
  })
}

// ── 工作区与新建运行 ──

export interface InitWorkspaceResult {
  approvalId: string
  workspaceId: string
  state: string
}

/** 为尚未初始化 Git 的工作区创建一次 Git 初始化审批（实际命令在审批通过后执行）。 */
export function useInitWorkspace() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (workspaceId: string) =>
      apiPost<InitWorkspaceResult & { requestId?: string }>(`/workspaces/${enc(workspaceId)}/init-requests`, {}),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['approvals'] })
      void qc.invalidateQueries({ queryKey: qk.workspaces })
    },
  })
}



export function usePickDirectory() {
  return useMutation({
    mutationFn: () => apiPost<PickDirectoryResult>('/directories/pick', { mode: 'directory' }),
    retry: false,
  })
}

export function useBindWorkspace() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: { path: string; name?: string }) =>
      apiPost<unknown>('/workspaces', { path: vars.path, ...(vars.name ? { name: vars.name } : {}) }).then((res) =>
        unwrapKey<WorkspaceView>(res, 'workspace'),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.workspaces })
    },
  })
}

export function useUnbindWorkspace() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (workspaceId: string) =>
      apiPost<unknown>(`/workspaces/${enc(workspaceId)}/unbind`, {}).then((res) =>
        unwrapKey<WorkspaceView>(res, 'workspace'),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.workspaces })
      void qc.invalidateQueries({ queryKey: qk.activeRun })
    },
  })
}

export interface CreateRunVars {
  workspaceId: string
  idea: string
  maxRounds?: number
  maxTopics?: number
  maxSubAgents?: number
  modelRef?: { providerId: string; modelId: string; effort?: 'low' | 'medium' | 'high' | 'max' }
}

export interface CreateRunResult {
  runId: string
  title: string
  status: RunStatus
  phase: Phase
  version: number
}

export function useCreateRun() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: CreateRunVars) =>
      apiPost<CreateRunResult>('/runs', {
        workspaceId: vars.workspaceId,
        idea: vars.idea,
        ...(vars.maxTopics != null ? { maxTopics: vars.maxTopics } : {}),
        ...(vars.maxSubAgents != null ? { maxSubAgents: vars.maxSubAgents } : {}),
        ...(typeof vars.maxRounds === 'number' ? { maxRounds: vars.maxRounds } : {}),
        ...(vars.modelRef ? { modelRef: vars.modelRef } : {}),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.activeRun })
      void qc.invalidateQueries({ queryKey: ['historyList'] })
    },
  })
}

// ── 设置：角色模板 / 供应商 / 模型 ──

export interface RoleModelRefVars {
  providerId: string
  modelId: string
  effort?: 'low' | 'medium' | 'high' | 'max'
}

export interface RoleCreateVars {
  name: string
  responsibility: string
  focus?: string[]
  skillIds?: string[]
  mcpToolIds?: string[]
  prompt?: string
  modelRef?: RoleModelRefVars
}

export interface RoleUpdateVars {
  templateId: string
  name?: string
  responsibility?: string
  focus?: string[]
  skillIds?: string[]
  mcpToolIds?: string[]
  prompt?: string
  /** null 清除角色模型覆盖，回到运行默认。 */
  modelRef?: RoleModelRefVars | null
}

export function useCreateRole() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: RoleCreateVars) =>
      apiPost<unknown>('/roles', vars).then((res) => unwrapKey<RoleTemplateView>(res, 'role')),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.roles })
    },
  })
}

export function useUpdateRole() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: RoleUpdateVars) => {
      const { templateId, ...body } = vars
      return apiPatch<unknown>(`/roles/${enc(templateId)}`, body).then((res) =>
        unwrapKey<RoleTemplateView>(res, 'role'),
      )
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.roles })
    },
  })
}

export interface ProviderCreateVars {
  name: string
  baseUrl: string
  protocol: 'chat_completions' | 'responses'
  credentialRef: string
  timeoutSec?: number
  enabled?: boolean
}

export interface ProviderUpdateVars {
  providerId: string
  name?: string
  baseUrl?: string
  protocol?: 'chat_completions' | 'responses'
  credentialRef?: string
  timeoutSec?: number
  enabled?: boolean
}

export function useCreateProvider() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: ProviderCreateVars) =>
      apiPost<unknown>('/providers', vars).then((res) => unwrapKey<ProviderView>(res, 'provider')),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.providers })
      void qc.invalidateQueries({ queryKey: qk.models })
    },
  })
}

export function useUpdateProvider() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: ProviderUpdateVars) => {
      const { providerId, ...body } = vars
      return apiPatch<unknown>(`/providers/${enc(providerId)}`, body).then((res) =>
        unwrapKey<ProviderView>(res, 'provider'),
      )
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.providers })
      void qc.invalidateQueries({ queryKey: qk.models })
    },
  })
}

export function useCheckProvider() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (providerId: string) =>
      apiPost<unknown>(`/providers/${enc(providerId)}/check`, {}).then((res) =>
        unwrapKey<ProviderCheckResult>(res, 'result'),
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.providers })
    },
  })
}

export interface ModelCreateVars {
  modelId: string
  providerId: string
  window?: number
  maxOutput?: number
  thinking?: boolean
  effort?: 'low' | 'medium' | 'high' | 'max'
  tools?: boolean
  images?: boolean
  cacheUsage?: boolean
}

export interface ModelUpdateVars {
  modelId: string
  window?: number
  maxOutput?: number
  thinking?: boolean
  effort?: 'low' | 'medium' | 'high' | 'max'
  tools?: boolean
  images?: boolean
  cacheUsage?: boolean
}

export function useCreateModel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: ModelCreateVars) =>
      apiPost<unknown>('/models', vars).then((res) => unwrapKey<ModelView>(res, 'model')),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.models })
    },
  })
}

export function useHistoryTrash() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ runId, trashed }: { runId: string; trashed: boolean }) =>
      apiRequest<{ runId: string; trashed: boolean }>(
        `/runs/${enc(runId)}${trashed ? '' : '/restore'}`,
        { method: trashed ? 'DELETE' : 'POST', body: {} },
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['historyList'] }),
  })
}

export function useDeleteModel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ modelId, ...body }: ModelDeleteRequest & { modelId: string }) =>
      apiRequest<{ deletedModelId: string }>(`/models/${enc(modelId)}`, { method: 'DELETE', body }),
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: qk.models }),
        qc.invalidateQueries({ queryKey: qk.providers }),
      ])
    },
  })
}

export function useUpdateModel() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (vars: ModelUpdateVars) => {
      const { modelId, ...body } = vars
      return apiPatch<unknown>(`/models/${enc(modelId)}`, body).then((res) =>
        unwrapKey<ModelView>(res, 'model'),
      )
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.models })
    },
  })
}
