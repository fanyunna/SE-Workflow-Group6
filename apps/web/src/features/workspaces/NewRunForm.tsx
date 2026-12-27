import { LimitFields, useLimitDraft } from '../settings/RunLimits.js'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { DEFAULT_MAX_ROUNDS, type WorkspaceView } from '@se-workflow/contracts'
import { useNavigate } from '../../app/router.js'
import { ErrorBanner } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { isApiError } from '../../transport/api.js'
import { useCreateRun } from '../../transport/mutations.js'
import { qk, useModels, useProviders } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'

export interface NewRunFormProps {
  workspaces: WorkspaceView[]
  selectedWorkspaceId: string
  onSelectWorkspace: (workspaceId: string) => void
  workspacesLoading: boolean
}

/**
 * 新建运行表单：工作区 + 想法 + 最大轮次 + 可选模型（默认全局默认）。
 * 仅在没有活动运行时渲染；全局唯一运行名额由后端校验（RUN_BUSY 时刷新活动运行状态并提示）。
 */
export function NewRunForm({ workspaces, selectedWorkspaceId, onSelectWorkspace, workspacesLoading }: NewRunFormProps) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const showToast = useAppStore((s) => s.showToast)
  const createRun = useCreateRun()
  const limits = useLimitDraft()
  const providersQuery = useProviders()
  const modelsQuery = useModels()

  const [idea, setIdea] = useState('')
  const [maxRounds, setMaxRounds] = useState(String(DEFAULT_MAX_ROUNDS))
  const [providerId, setProviderId] = useState('')
  const [modelId, setModelId] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [validation, setValidation] = useState<string | null>(null)

  const providers = providersQuery.data ?? []
  const models = modelsQuery.data ?? []
  const providerModels = models.filter((m) => m.providerId === providerId)
  const selectedWorkspace = workspaces.find((w) => w.workspaceId === selectedWorkspaceId) ?? null
  const gitBlocked = Boolean(selectedWorkspace && !selectedWorkspace.gitReady)
  const busy = createRun.isPending

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    if (!selectedWorkspaceId) {
      setValidation('请先绑定并选择一个工作区。')
      return
    }
    if (gitBlocked) {
      setValidation('所选工作区尚未初始化 Git：请先在右侧工作区卡片点击“初始化 Git”并批准一次，或换一个已初始化的工作区。')
      return
    }
    const trimmedIdea = idea.trim()
    if (!trimmedIdea) {
      setValidation('请填写需求想法后再创建运行。')
      return
    }
    const rounds = Number(maxRounds)
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) {
      setValidation('最大讨论轮次需为 1～10 的整数。')
      return
    }
    if (!limits.valid) {
      setValidation('最大议题数需为 1～10 的整数，最大子 Agent 数需为 1～40 的整数。')
      return
    }
    setValidation(null)
    setError(null)
    const modelRef = providerId && modelId ? { providerId, modelId } : undefined
    createRun.mutate(
      {
        workspaceId: selectedWorkspaceId,
        idea: trimmedIdea,
        maxRounds: rounds,
        ...limits.overrides,
        ...(modelRef ? { modelRef } : {}),
      },
      {
        onSuccess: (res) => {
          showToast('运行已创建，正在进入工作流')
          navigate(`/runs/${encodeURIComponent(res.runId)}`)
        },
        onError: (err) => {
          setError(err)
          if (isApiError(err) && (err.code === 'RUN_BUSY' || err.code === 'LAST_RUN_ACTIVE')) {
            // 全局名额被占用：刷新活动运行状态，页面会切换为“已有活动运行”说明。
            void queryClient.invalidateQueries({ queryKey: qk.activeRun })
            void queryClient.invalidateQueries({ queryKey: ['historyList'] })
          }
          if (isApiError(err) && err.code === 'GIT_NOT_READY') {
            // 绑定状态可能过期：刷新工作区列表，提示先完成 Git 初始化。
            void queryClient.invalidateQueries({ queryKey: qk.workspaces })
          }
        },
      },
    )
  }

  return (
    <form className="form-stack" onSubmit={submit} aria-label="新建运行表单" noValidate onInput={() => { if (validation) setValidation(null) }}>
      <div className="field">
        <label htmlFor="run-workspace">工作区</label>
        <select
          id="run-workspace"
          value={selectedWorkspaceId}
          onChange={(event) => onSelectWorkspace(event.target.value)}
          disabled={workspacesLoading || workspaces.length === 0 || busy}
          aria-describedby="run-workspace-hint"
        >
          {workspaces.length === 0 ? <option value="">尚未绑定工作区</option> : null}
          {workspaces.map((ws) => (
            <option key={ws.workspaceId} value={ws.workspaceId}>
              {ws.name} — {ws.realRoot}
              {ws.gitReady ? '' : '（Git 未初始化）'}
            </option>
          ))}
        </select>
        <small id="run-workspace-hint" className="hint">
          {workspaces.length === 0
            ? '请先在右侧绑定一个真实项目目录。'
            : selectedWorkspace && !selectedWorkspace.gitReady
              ? '请先在右侧点击“初始化 Git”并批准一次，或换一个已就绪的工作区。'
              : '直接读写该目录，改动即时生效；已有文件保留为差异对照。'}
        </small>
      </div>

      {selectedWorkspace && !selectedWorkspace.gitReady ? (
        <div className="warn-box">
          <b>Git 未初始化，暂不能创建运行</b>：请先在右侧工作区卡片点击“初始化 Git”请求审批，再到首页“待办审批”批准一次（批准后才会执行 git init）；
          拒绝则保持原状。也可以换一个已初始化 Git 的工作区。
        </div>
      ) : null}

      <div className="field">
        <label htmlFor="run-idea">需求想法</label>
        <textarea
          id="run-idea"
          rows={6}
          maxLength={8000}
          value={idea}
          disabled={busy}
          placeholder="描述想做的功能、已知限制与验收期望。例如：做一个实验室预约系统，学生按设备查询空闲时段并提交申请，管理员审批；同一设备同一时段只能批准一条。"
          aria-describedby="run-idea-hint"
          onChange={(event) => {
            setIdea(event.target.value)
            if (validation) setValidation(null)
          }}
        />
        <small id="run-idea-hint" className="hint">
          主持人会先澄清需求，再给出 1～3 个备选方案。<span className="counter">{idea.length}/8000</span>
        </small>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="run-max-rounds">最大讨论轮次</label>
          <input
            id="run-max-rounds"
            type="number"
            inputMode="numeric"
            min={1}
            max={10}
            step={1}
            value={maxRounds}
            disabled={busy}
            onChange={(event) => setMaxRounds(event.target.value)}
            aria-describedby="run-max-rounds-hint"
          />
          <small id="run-max-rounds-hint" className="hint">
            1～10；达到上限由主持人请求裁决。
          </small>
        </div>
        <fieldset className="field model-picker">
          <legend>模型（可选）</legend>
          <div className="field-row">
            <div className="field">
              <label htmlFor="run-provider">供应商</label>
              <select
                id="run-provider"
                value={providerId}
                disabled={busy || providers.length === 0}
                onChange={(event) => {
                  setProviderId(event.target.value)
                  setModelId('')
                }}
              >
                <option value="">使用全局默认</option>
                {providers.map((p) => (
                  <option key={p.providerId} value={p.providerId}>
                    {p.name}
                    {p.enabled ? '' : '（已停用）'}
                    {p.credentialConfigured ? '' : '（凭据未配置）'}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="run-model">模型</label>
              <select
                id="run-model"
                value={modelId}
                disabled={busy || !providerId || providerModels.length === 0}
                onChange={(event) => setModelId(event.target.value)}
              >
                <option value="">{providerId ? '使用该供应商默认模型' : '跟随全局默认'}</option>
                {providerModels.map((m) => (
                  <option key={m.modelId} value={m.modelId}>
                    {m.modelId}
                    {m.isDefault ? '（默认）' : ''}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <small className="hint">
            {providersQuery.isError || modelsQuery.isError
              ? '模型列表加载失败；仍可使用全局默认模型创建运行。'
              : '不选则使用全局默认；运行开始后模型配置冻结。'}
          </small>
        </fieldset>
      </div>

      <LimitFields draft={limits} disabled={busy} />
      {validation ? (
        <p className="form-error" role="alert">
          {validation}
        </p>
      ) : null}
      {error ? <ErrorBanner error={error} title="创建运行失败" /> : null}

      <div className="form-actions end wrap">
        <button type="submit" className="btn primary" disabled={busy || workspaces.length === 0 || gitBlocked}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="play" />}
          <span>{busy ? '正在创建…' : '创建并开始运行'}</span>
        </button>
      </div>
    </form>
  )
}
