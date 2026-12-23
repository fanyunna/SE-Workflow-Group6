import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { RunListItem, WorkspaceView } from '@se-workflow/contracts'
import { Link } from '../../app/router.js'
import { SidebarToggle } from '../../app/shell.js'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { ConfirmDialog } from '../../components/Modal.js'
import { RunStatusTag, StatusIcon } from '../../components/Status.js'
import { formatDateTime, formatElapsed, phaseTitle } from '../../app/format.js'
import { useBindWorkspace, useInitWorkspace, useUnbindWorkspace } from '../../transport/mutations.js'
import { useActiveRun, useWorkspaces } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { GlobalPendingApprovals } from '../approvals/GlobalPendingApprovals.js'
import { DirectoryBrowser } from './DirectoryBrowser.js'
import { NewRunForm } from './NewRunForm.js'

function gitStateInfo(workspace: WorkspaceView): { label: string; tone: 'ok' | 'wait' | 'err' } {
  if (workspace.gitState === 'ready' && workspace.gitReady) return { label: 'Git 已就绪', tone: 'ok' }
  if (workspace.gitState === 'missing') return { label: '目录缺失', tone: 'err' }
  return { label: 'Git 未初始化', tone: 'wait' }
}

function ActiveRunCard({ active }: { active: RunListItem }) {
  return (
    <section className="card active-card" aria-label="当前活动运行">
      <div className="row between wrap">
        <div className="row wrap">
          <span className="tag tone-info">
            <StatusIcon tone="info" spinning={active.status === 'active' || active.status === 'recovering'} />
            当前活动运行
          </span>
          <RunStatusTag status={active.status} />
          <span className="tag tone-muted">{phaseTitle(active.phase)}</span>
        </div>
        <small className="hint">全局唯一运行名额 · 暂停不会释放</small>
      </div>
      <h2 className="active-title">{active.title}</h2>
      <div className="row wrap active-meta">
        <span>
          <Icon name="folder" /> {active.workspaceLabel}
        </span>
        <span>
          <Icon name="code" /> {active.runId}
        </span>
        <span>
          <Icon name="clock" /> 开始 {formatDateTime(active.startedAt)}
        </span>
        <span>
          <Icon name="clock" /> 已用时 {formatElapsed(active.elapsedMs)}
        </span>
        {active.stopReason ? (
          <span className="danger-text">
            <Icon name="alert" /> 停止原因：{active.stopReason}
          </span>
        ) : null}
      </div>
      <div className="row wrap active-actions">
        <Link className="btn primary" to={`/runs/${encodeURIComponent(active.runId)}`}>
          <Icon name="play" />
          <span>继续运行</span>
        </Link>
        <Link className="btn" to={`/history/${encodeURIComponent(active.runId)}`}>
          <Icon name="history" />
          <span>只读回放</span>
        </Link>
        <Link className="btn" to="/history">
          <Icon name="list" />
          <span>全部运行历史</span>
        </Link>
      </div>
      <p className="hint">
        等待裁决、命令审批或暂停中的运行仍占用名额。待办请返回当前运行核对后处理；历史回放不会改变运行状态。
      </p>
    </section>
  )
}

interface BindFormProps {
  onBound: (workspace: WorkspaceView) => void
}

function BindForm({ onBound }: BindFormProps) {
  const bindMutation = useBindWorkspace()
  const showToast = useAppStore((s) => s.showToast)
  const [path, setPath] = useState('')
  const [name, setName] = useState('')
  const [browserOpen, setBrowserOpen] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [validation, setValidation] = useState<string | null>(null)
  const busy = bindMutation.isPending

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (busy) return
    const trimmed = path.trim()
    if (!trimmed) {
      setValidation('请填写工作区路径（真实项目根目录）。')
      return
    }
    setValidation(null)
    setError(null)
    bindMutation.mutate(
      { path: trimmed, ...(name.trim() ? { name: name.trim() } : {}) },
      {
        onSuccess: (workspace) => {
          setPath('')
          setName('')
          setBrowserOpen(false)
          showToast(`已绑定工作区：${workspace.name}`)
          onBound(workspace)
        },
        onError: (err) => setError(err),
      },
    )
  }

  return (
    <form className="form-stack bind-form" onSubmit={submit} aria-label="绑定工作区表单" noValidate>
      <div className="field">
        <label htmlFor="ws-path">工作区路径</label>
        <input
          id="ws-path"
          type="text"
          value={path}
          maxLength={1000}
          disabled={busy}
          placeholder="例如 /home/you/projects/my-app"
          autoComplete="off"
          aria-describedby="ws-path-hint"
          onChange={(event) => {
            setPath(event.target.value)
            if (validation) setValidation(null)
          }}
        />
        <small id="ws-path-hint" className="hint">
          选择真实项目根目录；程序不会复制项目或自动提交代码。没有 Git 的目录可以绑定，但创建运行前需要批准初始化。
        </small>
      </div>
      <div className="field">
        <label htmlFor="ws-name">显示名称（可选）</label>
        <input
          id="ws-name"
          type="text"
          value={name}
          maxLength={120}
          disabled={busy}
          placeholder="例如 lab-booking；留空则由服务端按目录生成"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      {validation ? (
        <p className="form-error" role="alert">
          {validation}
        </p>
      ) : null}
      {error ? <ErrorBanner error={error} title="绑定工作区失败" /> : null}
      <div className="row wrap">
        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="plus" />}
          <span>{busy ? '正在绑定…' : '绑定工作区'}</span>
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => setBrowserOpen((v) => !v)}
          aria-expanded={browserOpen}
          aria-controls="dir-browser-panel"
        >
          <Icon name="folder" />
          <span>{browserOpen ? '收起目录浏览' : '浏览本机目录'}</span>
        </button>
      </div>
      {browserOpen ? (
        <div id="dir-browser-panel">
          <DirectoryBrowser
            initialPath={path}
            onPick={(picked) => {
              setPath(picked)
              setBrowserOpen(false)
              if (validation) setValidation(null)
            }}
            onClose={() => setBrowserOpen(false)}
          />
        </div>
      ) : null}
    </form>
  )
}

/**
 * 工作台 /：
 * - 活动运行卡片（继续运行）或“当前没有活动运行”说明；
 * - 全局待办（无 runId 的 Git 初始化审批可在此处理，运行内待批给前往入口）；
 * - 新建运行表单（已有活动运行时禁用并解释全局互斥）；
 * - 工作区列表、绑定表单（可选目录浏览）、解绑确认。
 */
export function HomePage() {
  const activeQuery = useActiveRun()
  const workspacesQuery = useWorkspaces()
  const unbindMutation = useUnbindWorkspace()
  const initMutation = useInitWorkspace()
  const showToast = useAppStore((s) => s.showToast)
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState('')
  const [unbindTarget, setUnbindTarget] = useState<WorkspaceView | null>(null)
  const [unbindError, setUnbindError] = useState<unknown>(null)
  const [initBusyId, setInitBusyId] = useState<string | null>(null)
  const [initError, setInitError] = useState<{ workspaceId: string; error: unknown } | null>(null)

  const active = activeQuery.data?.active ?? null
  const workspaces = workspacesQuery.data ?? []

  // 默认选中第一个 Git 就绪的工作区；列表变化时保证选择有效。
  useEffect(() => {
    if (workspaces.length === 0) {
      if (selectedWorkspaceId) setSelectedWorkspaceId('')
      return
    }
    if (!selectedWorkspaceId || !workspaces.some((w) => w.workspaceId === selectedWorkspaceId)) {
      const preferred = workspaces.find((w) => w.gitReady) ?? workspaces[0]
      if (preferred) setSelectedWorkspaceId(preferred.workspaceId)
    }
  }, [workspaces, selectedWorkspaceId])

  const requestInit = (workspace: WorkspaceView) => {
    if (initBusyId) return
    setInitError(null)
    setInitBusyId(workspace.workspaceId)
    initMutation.mutate(workspace.workspaceId, {
      onSuccess: (result) => {
        setInitBusyId(null)
        showToast(`已创建 Git 初始化审批 ${result.approvalId}，请在“待办审批”中批准一次`)
      },
      onError: (error) => {
        setInitBusyId(null)
        setInitError({ workspaceId: workspace.workspaceId, error })
      },
    })
  }

  const confirmUnbind = () => {
    if (!unbindTarget || unbindMutation.isPending) return
    const target = unbindTarget
    setUnbindError(null)
    unbindMutation.mutate(target.workspaceId, {
      onSuccess: () => {
        showToast(`已解绑工作区：${target.name}（历史记录仍保留）`)
        setUnbindTarget(null)
        if (selectedWorkspaceId === target.workspaceId) setSelectedWorkspaceId('')
      },
      onError: (err) => setUnbindError(err),
    })
  }

  return (
    <div className="page home-page">
      <header className="topbar">
        <SidebarToggle />
        <h1 className="run-title">工作台</h1>
        <span className="tag tone-muted desktop-only">
          <Icon name="spark" /> 序流 · SE Workflow
        </span>
        <div className="push" />
        <Link className="btn sm" to="/history">
          <Icon name="history" />
          <span>运行历史</span>
        </Link>
        <Link className="btn sm" to="/settings">
          <Icon name="settings" />
          <span>模型与设置</span>
        </Link>
      </header>
      <div className="page-scroll">
        <div className="content home-content">
          {activeQuery.isPending ? (
            <div className="card">
              <LoadingBlock label="检查活动运行…" />
            </div>
          ) : activeQuery.isError ? (
            <ErrorBanner
              error={activeQuery.error}
              title="活动运行状态加载失败"
              onRetry={() => void activeQuery.refetch()}
            />
          ) : active ? (
            <ActiveRunCard active={active} />
          ) : (
            <section className="card active-empty" aria-label="当前没有活动运行">
              <div className="row wrap">
                <span className="tag tone-ok">
                  <StatusIcon tone="ok" /> 当前没有活动运行
                </span>
                <span className="hint">所有工作区共用一个运行名额；随时可以开始新运行。</span>
              </div>
              <h2>开始一次新的工作流</h2>
              <p>
                绑定一个真实项目根目录，写下想做的功能即可创建运行。运行会从需求澄清开始，经方案确认、群聊讨论、规格审查、任务编排与并行执行，最终交付到原工作区。
              </p>
              <p className="hint">历史回放与查看旧记录不占用运行名额；结束的运行不能继续执行，重新开始会产生新的运行编号。</p>
            </section>
          )}

          <GlobalPendingApprovals activeRunId={active?.runId ?? null} />

          <div className="home-grid">
            <section className="card home-section" aria-labelledby="new-run-heading">
              <div className="section-head">
                <h2 id="new-run-heading">
                  <Icon name="plus" /> 新建运行
                </h2>
                {active ? (
                  <span className="tag tone-wait">
                    <Icon name="lock" /> 已占用运行名额
                  </span>
                ) : (
                  <span className="tag tone-ok">
                    <Icon name="play" /> 可以新建
                  </span>
                )}
              </div>
              {active ? (
                <div className="disabled-panel" aria-describedby="global-run-lock-hint">
                  <div className="warn-box">
                    <b>已有一个活动运行</b>：“{active.title}”正在占用全局唯一运行名额，暂停也不会释放。请先返回当前运行处理待办、恢复或取消；也可以查看历史记录。
                  </div>
                  <div className="row wrap">
                    <Link className="btn primary" to={`/runs/${encodeURIComponent(active.runId)}`}>
                      <Icon name="play" />
                      <span>返回活动运行</span>
                    </Link>
                    <Link className="btn" to="/history">
                      <Icon name="history" />
                      <span>查看运行历史</span>
                    </Link>
                  </div>
                  <p id="global-run-lock-hint" className="hint">
                    全局互斥：同一时间只能有一个活动运行（含等待用户、暂停、恢复中、取消中）；浏览历史不会占用第二个名额，也不会影响当前运行。
                  </p>
                </div>
              ) : (
                <NewRunForm
                  workspaces={workspaces}
                  selectedWorkspaceId={selectedWorkspaceId}
                  onSelectWorkspace={setSelectedWorkspaceId}
                  workspacesLoading={workspacesQuery.isPending}
                />
              )}
            </section>

            <section className="card home-section" aria-labelledby="workspaces-heading">
              <div className="section-head">
                <h2 id="workspaces-heading">
                  <Icon name="folder" /> 工作区
                </h2>
                <span className="tag tone-muted">{workspaces.length} 个已绑定</span>
              </div>
              {workspacesQuery.isPending ? <LoadingBlock label="加载工作区…" /> : null}
              {workspacesQuery.isError ? (
                <ErrorBanner
                  error={workspacesQuery.error}
                  title="工作区列表加载失败"
                  onRetry={() => void workspacesQuery.refetch()}
                />
              ) : null}
              {!workspacesQuery.isPending && !workspacesQuery.isError && workspaces.length === 0 ? (
                <EmptyState compact icon="folder" title="尚未绑定任何工作区">
                  在下方填写真实项目根目录并绑定；绑定后才能创建运行。
                </EmptyState>
              ) : null}
              {workspaces.length > 0 ? (
                <ul className="ws-list" aria-label="已绑定工作区">
                  {workspaces.map((ws) => {
                    const gitInfo = gitStateInfo(ws)
                    const isSelected = ws.workspaceId === selectedWorkspaceId
                    return (
                      <li key={ws.workspaceId} className={`ws-card ${isSelected ? 'selected' : ''}`.trim()}>
                        <div className="row between wrap">
                          <div className="row wrap">
                            <b>{ws.name}</b>
                            <span className={`tag tone-${gitInfo.tone}`}>
                              <StatusIcon tone={gitInfo.tone} /> {gitInfo.label}
                            </span>
                            {ws.dirty ? (
                              <span className="tag tone-wait">
                                <Icon name="alert" /> 有未提交改动
                              </span>
                            ) : null}
                            {ws.head ? <span className="tag tone-muted">HEAD {ws.head.slice(0, 8)}</span> : null}
                            {isSelected && !active ? <span className="tag tone-info">用于新建</span> : null}
                          </div>
                          <div className="row wrap">
                            {!ws.gitReady ? (
                              <button
                                type="button"
                                className="btn sm"
                                onClick={() => requestInit(ws)}
                                disabled={ws.gitState === 'missing' || initBusyId !== null}
                                aria-label={`为工作区 ${ws.name} 请求 Git 初始化审批`}
                                title={
                                  ws.gitState === 'missing'
                                    ? '目录当前不可用，无法初始化'
                                    : '创建一次 Git 初始化审批；在“待办审批”中批准一次后才会执行 git init'
                                }
                              >
                                {initBusyId === ws.workspaceId ? (
                                  <span className="spinner" aria-hidden="true" />
                                ) : (
                                  <Icon name="terminal" />
                                )}
                                <span>{ws.gitState === 'missing' ? '目录缺失' : '初始化 Git'}</span>
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="btn sm"
                              onClick={() => setSelectedWorkspaceId(ws.workspaceId)}
                              disabled={Boolean(active) || isSelected || !ws.gitReady}
                              title={
                                active
                                  ? '已有活动运行，暂时不能新建'
                                  : !ws.gitReady
                                    ? '请先完成 Git 初始化后再用于新建运行'
                                    : '选择此工作区用于新建运行'
                              }
                            >
                              <Icon name="check" />
                              <span>{isSelected ? '已选择' : '用于新建'}</span>
                            </button>
                            <button
                              type="button"
                              className="btn sm danger"
                              onClick={() => {
                                setUnbindError(null)
                                setUnbindTarget(ws)
                              }}
                              aria-label={`解绑工作区 ${ws.name}`}
                            >
                              <Icon name="trash" />
                              <span>解绑</span>
                            </button>
                          </div>
                        </div>
                        {initError?.workspaceId === ws.workspaceId ? (
                          <ErrorBanner
                            error={initError.error}
                            title="请求 Git 初始化失败"
                            onRetry={() => requestInit(ws)}
                            compact
                          />
                        ) : null}
                        <div className="ws-path">
                          <Icon name="folder" />
                          <code title={ws.realRoot}>{ws.realRoot}</code>
                        </div>
                        <small className="hint">
                          工作区 ID {ws.workspaceId} · 绑定于 {formatDateTime(ws.createdAt)}
                          {ws.gitState === 'missing' ? ' · 目录当前不可用，不能由旧路径发起写操作' : ''}
                          {!ws.gitReady && ws.gitState !== 'missing'
                            ? ' · 创建运行前需先“初始化 Git”并批准一次'
                            : ''}
                        </small>
                      </li>
                    )
                  })}
                </ul>
              ) : null}

              <div className="bind-block">
                <h3 className="section-title">
                  <Icon name="plus" /> 绑定新工作区
                </h3>
                <BindForm
                  onBound={(workspace) => {
                    setSelectedWorkspaceId(workspace.workspaceId)
                  }}
                />
              </div>
            </section>
          </div>

          <section className="card home-section hints-card" aria-label="使用提示">
            <h3 className="section-title">
              <Icon name="info" /> 使用提示
            </h3>
            <ul className="tips-list">
              <li>运行直接读写共享工作区：执行期间文件会立即变化，重要内容可提前自行保存版本。</li>
              <li>Shell 命令默认逐条审批；可在运行页切换为“本次全部批准”，仅限本次运行。</li>
              <li>刷新页面不会产生新的审批或重新启动任务；待办与实时进度会从快照与事件流恢复。</li>
              <li>运行历史是只读回放：不会重新执行命令、写文件或改变当前运行；不会读取当前目录补齐过去内容。</li>
            </ul>
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(unbindTarget)}
        title={`解绑工作区「${unbindTarget?.name ?? ''}」？`}
        confirmLabel="确认解绑"
        cancelLabel="取消"
        danger
        busy={unbindMutation.isPending}
        error={unbindError}
        onConfirm={confirmUnbind}
        onCancel={() => {
          if (unbindMutation.isPending) return
          setUnbindTarget(null)
          setUnbindError(null)
        }}
      >
        <p>解绑后不会删除磁盘上的项目文件，也不会删除历史运行记录；只是不再作为可新建运行的工作区。</p>
        <p className="hint">
          若当前运行或待批审批仍关联该工作区，服务端可能拒绝解绑（409）；请先在运行页处理，或取消/结束运行后再解绑。
        </p>
      </ConfirmDialog>
    </div>
  )
}
