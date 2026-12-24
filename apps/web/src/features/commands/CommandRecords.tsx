import { useState } from 'react'
import { ErrorBanner } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { StatusIcon } from '../../components/Status.js'
import { formatElapsed, formatTime } from '../../app/format.js'
import { useStopCommand } from '../../transport/mutations.js'
import { useAppStore } from '../../transport/store.js'
import {
  commandExitLabel,
  commandStateTitle,
  commandStateTone,
  isOutputTruncated,
} from './commands.js'
import type { CommandEntry } from './commands.js'

export interface CommandRecordsProps {
  runId: string
  commands: CommandEntry[]
  /** 只读（历史回放/交付清单）：不渲染停止按钮。 */
  readOnly?: boolean
  /** 是否允许对运行中的命令提供“停止命令”（仅 live 运行页的审批标签开启）。 */
  allowStop?: boolean
  /** 无命令时的提示；传 null 表示空态不渲染。 */
  emptyHint?: string | null
}

/**
 * 命令记录区（审批标签 / 交付清单共用）：
 * - 展示命令状态、退出码/信号、输出摘要（折叠在 `<details>` 中，截断时标“已截断”）；
 * - 仅 live 运行页且 allowStop 时，对 `running` 命令提供“停止命令”，调用
 *   `POST /runs/:r/commands/:c/stop`（useStopCommand）。
 * 不使用复制命令按钮，避免与历史只读边界混淆。
 */
export function CommandRecords({ runId, commands, readOnly = false, allowStop = false, emptyHint }: CommandRecordsProps) {
  const stopMutation = useStopCommand(runId)
  const showToast = useAppStore((s) => s.showToast)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<unknown>(null)

  const stop = (commandId: string) => {
    if (readOnly || busyId) return
    setError(null)
    setBusyId(commandId)
    stopMutation.mutate(commandId, {
      onSuccess: () => {
        setBusyId(null)
        showToast('已请求停止命令，等待进程退出')
      },
      onError: (err) => {
        setBusyId(null)
        setError(err)
      },
    })
  }

  if (commands.length === 0) {
    if (emptyHint === null) return null
    return (
      <section className="command-records" aria-label="命令记录">
        {error ? <ErrorBanner error={error} title="停止命令失败" compact onRetry={() => setError(null)} retryLabel="关闭错误" /> : null}
        <p className="hint">{emptyHint ?? '尚无命令记录。'}</p>
      </section>
    )
  }

  return (
    <section className="command-records" aria-label="命令记录">
      {error ? <ErrorBanner error={error} title="停止命令失败" compact onRetry={() => setError(null)} retryLabel="关闭错误" /> : null}
      <ul className="command-list">
        {commands.map((command, index) => {
          const tone = commandStateTone(command.state)
          const truncated = isOutputTruncated(command)
          const canStop = allowStop && !readOnly && command.state === 'running'
          const running = command.state === 'running'
          return (
            <li
              key={`${command.commandId}-${index}`}
              className={`command-item tone-${tone}`}
              data-command-id={command.commandId}
              data-command-state={command.state}
              data-command-source={command.source}
            >
              <div className="command-item-head row wrap">
                <span className="tag tone-muted">
                  <Icon name="terminal" /> 命令
                </span>
                <span className={`tag tone-${tone}`}>
                  <StatusIcon tone={tone} spinning={running} />
                  {commandStateTitle(command.state)}
                </span>
                {command.state === 'exited' || command.state === 'failed' || command.state === 'timed_out' ? (
                  <span className={`tag ${command.exitCode != null && command.exitCode !== 0 ? 'tone-err' : 'tone-muted'}`}>
                    {commandExitLabel(command)}
                  </span>
                ) : command.signal ? (
                  <span className="tag tone-muted">{commandExitLabel(command)}</span>
                ) : null}
                {command.approvalId ? <span className="hint">审批 {command.approvalId}</span> : null}
                {command.agentId ? <span className="hint">Agent {command.agentId}</span> : null}
                {command.taskId ? <span className="hint">任务 {command.taskId}</span> : null}
                {command.durationMs != null ? (
                  <span className="hint">耗时 {formatElapsed(command.durationMs)}</span>
                ) : null}
                {command.startedAt ? (
                  <span className="hint">
                    开始 <time dateTime={command.startedAt}>{formatTime(command.startedAt)}</time>
                  </span>
                ) : null}
                {command.endedAt ? (
                  <span className="hint">
                    结束 <time dateTime={command.endedAt}>{formatTime(command.endedAt)}</time>
                  </span>
                ) : null}
                <span className="push" />
                {canStop ? (
                  <button
                    type="button"
                    className="btn sm danger stop-command-btn"
                    onClick={() => stop(command.commandId)}
                    disabled={busyId === command.commandId}
                    aria-label={`停止命令 ${command.commandId}`}
                    title="停止正在运行的命令（不会撤销已产生的文件改动）"
                  >
                    {busyId === command.commandId ? <span className="spinner" aria-hidden="true" /> : <Icon name="stop" />}
                    <span>停止命令</span>
                  </button>
                ) : null}
              </div>
              <pre className="command-text" tabIndex={0} aria-label={`命令全文 ${command.commandId}`}>
                {command.command || '（无命令内容）'}
              </pre>
              {command.cwd ? (
                <p className="hint command-cwd">
                  <Icon name="folder" /> 工作目录：<code>{command.cwd}</code>
                </p>
              ) : null}
              {command.reason ? (
                <p className="hint command-reason">
                  <b>说明：</b>
                  {command.reason}
                </p>
              ) : null}
              {command.source === 'approval' ? (
                <p className="hint command-source-note">
                  <Icon name="info" /> 来自审批记录兜底：快照未提供命令列表，因此不含输出摘要与退出码。
                </p>
              ) : null}
              {command.outputPreview ? (
                <details className="command-output">
                  <summary>
                    <Icon name="terminal" /> 输出摘要
                    {truncated ? <span className="tag tone-wait inline-tag">已截断</span> : null}
                  </summary>
                  <pre className="command-output-text">{command.outputPreview}</pre>
                  {truncated ? (
                    <p className="hint">
                      <Icon name="alert" /> 输出较长已被截断，仅显示前一部分预览；完整输出请查看服务端记录。
                    </p>
                  ) : null}
                </details>
              ) : (
                <p className="hint command-no-output">无输出摘要{command.source === 'approval' ? '（审批记录不含命令输出）' : '。'}</p>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
