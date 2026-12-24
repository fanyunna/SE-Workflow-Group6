import { useState } from 'react'
import { isTerminalRunStatus } from '@se-workflow/contracts'
import type { RunSnapshot } from '@se-workflow/contracts'
import { Link } from '../../app/router.js'
import { Icon } from '../../components/icons.js'
import { ErrorBanner } from '../../components/Feedback.js'
import { ConfirmDialog, Modal } from '../../components/Modal.js'
import { RunStatusTag } from '../../components/Status.js'
import { SHELL_POLICY_TITLES, phaseTitle } from '../../app/format.js'
import { SidebarToggle } from '../../app/shell.js'
import { useRunLifecycle, useShellPolicy } from '../../transport/mutations.js'
import { useAppStore } from '../../transport/store.js'
import type { RunTodoSummary } from './runTodo.js'

export interface RunTopBarProps {
  runId: string
  snapshot: RunSnapshot
  activeRunId: string | null
  todo: RunTodoSummary
  onOpenTodos: () => void
}

/**
 * 运行页顶栏：工作区、运行标题、状态、审批模式（逐条/本次全部批准，可切换）、
 * 暂停/恢复、取消、待办数、返回活动运行入口与窄屏图/详情切换。
 */
export function RunTopBar({ runId, snapshot, activeRunId, todo, onOpenTodos }: RunTopBarProps) {
  const lifecycle = useRunLifecycle(runId)
  const policyMutation = useShellPolicy(runId)
  const showToast = useAppStore((s) => s.showToast)
  const mobilePane = useAppStore((s) => s.mobilePane)
  const setMobilePane = useAppStore((s) => s.setMobilePane)

  const [busyAction, setBusyAction] = useState<'pause' | 'resume' | 'cancel' | 'policy' | null>(null)
  const [actionError, setActionError] = useState<unknown>(null)
  const [cancelOpen, setCancelOpen] = useState(false)
  const [cancelError, setCancelError] = useState<unknown>(null)
  const [policyOpen, setPolicyOpen] = useState(false)
  const [policyError, setPolicyError] = useState<unknown>(null)

  const status = snapshot.status
  const isTerminal = isTerminalRunStatus(status)
  const readOnly = snapshot.readOnly || isTerminal
  const transitional = status === 'pausing' || status === 'cancelling'
  const paused = status === 'paused'
  const canPause = status === 'active' || status === 'waiting' || status === 'recovering'
  const canResume = status === 'paused'
  // 取消始终可达：仅终态与已取消（cancelling）时不可再点；pausing 过渡态仍允许取消。
  const canCancel = !isTerminal && status !== 'cancelling'
  const policy = snapshot.config?.shellPolicy ?? 'ask'
  const busy = busyAction !== null

  const runPauseResume = () => {
    const action = paused ? 'resume' : 'pause'
    if (action === 'pause' && !canPause) return
    if (action === 'resume' && !canResume) return
    setActionError(null)
    setBusyAction(action)
    lifecycle.mutate(
      { action, expectedVersion: snapshot.version },
      {
        onSuccess: () => {
          setBusyAction(null)
          showToast(action === 'pause' ? '已请求暂停，等待当前步骤安全停下' : '已请求恢复运行')
        },
        onError: (err) => {
          setBusyAction(null)
          setActionError(err)
        },
      },
    )
  }

  const openCancel = () => {
    if (!canCancel || busy) return
    setCancelError(null)
    setCancelOpen(true)
  }

  const confirmCancel = () => {
    if (!canCancel || busy) return
    setBusyAction('cancel')
    lifecycle.mutate(
      { action: 'cancel', expectedVersion: snapshot.version },
      {
        onSuccess: () => {
          setBusyAction(null)
          setCancelOpen(false)
          showToast('已请求取消运行；已有文件改动会保留')
        },
        onError: (err) => {
          setBusyAction(null)
          setCancelError(err)
        },
      },
    )
  }

  const openPolicy = () => {
    if (readOnly || busy || status === 'cancelling') return
    setPolicyError(null)
    setPolicyOpen(true)
  }

  const applyPolicy = (next: 'ask' | 'allow_all') => {
    if (next === policy) {
      setPolicyOpen(false)
      return
    }
    setPolicyError(null)
    setBusyAction('policy')
    policyMutation.mutate(next, {
      onSuccess: () => {
        setBusyAction(null)
        setPolicyOpen(false)
        showToast(next === 'allow_all' ? '已开启本次运行全部批准' : '后续命令恢复逐条审批')
      },
      onError: (err) => {
        setBusyAction(null)
        setPolicyError(err)
      },
    })
  }

  const togglePane = () => setMobilePane(mobilePane === 'map' ? 'detail' : 'map')

  return (
    <>
      <header className="topbar">
        <SidebarToggle />
        <div className="crumb" title={snapshot.workspaceLabel}>
          <Icon name="folder" />
          <span>{snapshot.workspaceLabel}</span>
        </div>
        <h1 className="run-title" title={snapshot.title}>
          {snapshot.title}
        </h1>
        <RunStatusTag status={status} />
        <small className="hint desktop-only">阶段：{phaseTitle(snapshot.phase)}</small>
        <div className="push" />

        {activeRunId && activeRunId !== runId ? (
          <Link className="btn sm" to={`/runs/${encodeURIComponent(activeRunId)}`}>
            <Icon name="play" />
            <span>返回活动运行</span>
          </Link>
        ) : null}

        <button
          type="button"
          className={`todo-pill ${todo.todoCount > 0 ? 'has-todo' : ''}`.trim()}
          onClick={onOpenTodos}
          disabled={todo.todoCount === 0}
          aria-label={`待办 ${todo.todoCount} 项：${todo.openInteractions.length} 个业务表单，${todo.pendingApprovals.length} 个待批命令`}
          title={
            todo.todoCount > 0
              ? `待办：${todo.openInteractions.length} 个表单 + ${todo.pendingApprovals.length} 个审批`
              : '当前没有待办'
          }
        >
          <Icon name="clock" />
          <span>待办 {todo.todoCount}</span>
        </button>

        <button
          type="button"
          className={`btn sm approval-mode ${policy === 'allow_all' ? 'wait-outline' : ''}`.trim()}
          onClick={openPolicy}
          disabled={readOnly || busy || status === 'cancelling'}
          aria-label={`审批模式：${SHELL_POLICY_TITLES[policy]}，点击切换`}
          title="Shell 审批模式：逐条审批 / 本次全部批准（仅限本次运行）"
        >
          <Icon name="shield" />
          <span>{SHELL_POLICY_TITLES[policy]}</span>
        </button>

        {!readOnly ? (
          <>
            {paused ? (
              <button type="button" className="btn sm pause-btn primary" onClick={runPauseResume} disabled={busy || !canResume}>
                {busyAction === 'resume' ? <span className="spinner" aria-hidden="true" /> : <Icon name="play" />}
                <span>恢复</span>
              </button>
            ) : (
              <button
                type="button"
                className="btn sm pause-btn"
                onClick={runPauseResume}
                disabled={!canPause || busy}
                aria-label={transitional ? '暂停中' : '暂停运行'}
              >
                {busyAction === 'pause' ? <span className="spinner" aria-hidden="true" /> : <Icon name="pause" />}
                <span>{status === 'pausing' ? '暂停中…' : '暂停'}</span>
              </button>
            )}
            <button
              type="button"
              className="btn sm danger cancel-btn"
              onClick={openCancel}
              disabled={!canCancel || busy}
              aria-label={status === 'cancelling' ? '取消中' : '取消运行'}
            >
              {busyAction === 'cancel' ? <span className="spinner" aria-hidden="true" /> : <Icon name="stop" />}
              <span>{status === 'cancelling' ? '取消中…' : '取消'}</span>
            </button>
          </>
        ) : (
          <Link className="btn sm" to={`/history/${encodeURIComponent(runId)}`}>
            <Icon name="history" />
            <span>查看历史回放</span>
          </Link>
        )}

        <button
          type="button"
          className="btn sm mobile-only"
          onClick={togglePane}
          aria-label={mobilePane === 'map' ? '切换到详情' : '切换到流程'}
        >
          <Icon name={mobilePane === 'map' ? 'doc' : 'flow'} />
          <span>{mobilePane === 'map' ? '详情' : '流程'}</span>
        </button>
      </header>

      {actionError ? (
        <div className="topbar-error">
          <ErrorBanner error={actionError} title="运行控制失败" onRetry={() => setActionError(null)} retryLabel="关闭错误" compact />
        </div>
      ) : null}

      <ConfirmDialog
        open={cancelOpen}
        title="取消本次运行？"
        confirmLabel="确认取消运行"
        cancelLabel="继续运行"
        danger
        busy={busyAction === 'cancel'}
        error={cancelError}
        onConfirm={confirmCancel}
        onCancel={() => {
          if (busyAction === 'cancel') return
          setCancelOpen(false)
          setCancelError(null)
        }}
      >
        <p>停止后将释放全局运行名额。共享工作区里已有的文件改动会保留。</p>
        <ul className="modal-list">
          <li>不会自动撤销已写入的代码，不会执行 git reset / clean / stash。</li>
          <li>正在运行的命令可能已有部分效果，请查看退出信息与文件差异后再决定是否重做。</li>
          <li>已取消的运行仍可在“运行历史”中只读回放，但不能继续执行。</li>
        </ul>
      </ConfirmDialog>

      <Modal
        open={policyOpen}
        title="Shell 审批方式"
        onClose={() => {
          if (busyAction === 'policy') return
          setPolicyOpen(false)
          setPolicyError(null)
        }}
        error={policyError}
        footer={
          <>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (busyAction === 'policy') return
                setPolicyOpen(false)
              }}
              disabled={busyAction === 'policy'}
            >
              关闭
            </button>
            <button
              type="button"
              className={`btn ${policy === 'ask' ? 'primary' : ''}`.trim()}
              onClick={() => applyPolicy('ask')}
              disabled={busyAction === 'policy'}
            >
              <Icon name="shield" />
              <span>逐条审批</span>
            </button>
            <button
              type="button"
              className={`btn ${policy === 'allow_all' ? 'primary' : ''}`.trim()}
              onClick={() => applyPolicy('allow_all')}
              disabled={busyAction === 'policy'}
            >
              <Icon name="shield" />
              <span>本次运行全部批准</span>
            </button>
          </>
        }
      >
        <div className="warn-box">
          <b>全部批准仅限本次运行</b>，会放行当前待批及接下来的 Shell 调用。Shell 可以使用宿主权限，工作目录无法限制其访问范围。运行结束后授权清除，恢复默认逐条审批。
        </div>
        <p>
          当前模式：<b>{SHELL_POLICY_TITLES[policy]}</b>。
          {policy === 'allow_all'
            ? ' 当前待批与后续 Shell 命令将自动放行（影响到的待批请求会返回在响应中）。'
            : ' 每条 Shell 命令都会先进入审批队列，核对命令原文与工作目录后再批准或拒绝。'}
        </p>
        <p className="hint">
          切换模式不会替您确认命令内容；仍建议核对命令原文、工作目录与发起者。审批必须在本活动运行页提交。
        </p>
      </Modal>
    </>
  )
}
