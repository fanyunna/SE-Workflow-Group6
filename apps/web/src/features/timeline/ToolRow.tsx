import type { ApprovalView, ToolCallView } from '@se-workflow/contracts'
import { Icon } from '../../components/icons.js'
import { ToolStatusTag } from '../../components/Status.js'
import { toolTitle, truncate } from '../../app/format.js'
import { approvalHintForTool } from './toolTrace.js'

export interface ToolRowProps {
  tool: ToolCallView
  approvals: ApprovalView[]
  defaultOpen?: boolean
}

/**
 * 对话中的工具行：默认折叠，摘要显示 操作（工具名/中文标题）+ 目标（参数摘要）+ 状态；
 * 展开后显示脱敏参数摘要、结果摘要、错误与序号。工具输出不执行任何内容。
 */
export function ToolRow({ tool, approvals, defaultOpen = false }: ToolRowProps) {
  const hint = approvalHintForTool(tool, approvals)
  const title = toolTitle(tool.name)
  const target = truncate((tool.argumentsSummary || '—').replace(/\s+/g, ' '), 72)
  return (
    <details className="tool-row" open={defaultOpen} data-tool-call-id={tool.toolCallId}>
      <summary>
        <span className="tool-op">
          <Icon name={tool.name === 'shell' ? 'terminal' : 'wrench'} />
          <b>{title}</b>
          <code>{tool.name}</code>
        </span>
        <span className="tool-target" title={tool.argumentsSummary || ''}>
          {target}
        </span>
        {hint ? (
          <span className={`tag tone-${hint.tone} inline-tag`}>
            <Icon name="shield" /> {hint.label}
          </span>
        ) : null}
        <span className="push">
          <ToolStatusTag status={tool.status} />
        </span>
      </summary>
      <div className="tool-body">
        <dl className="kv">
          <div>
            <dt>操作</dt>
            <dd>
              {title}（<code>{tool.name}</code>）
            </dd>
          </div>
          <div>
            <dt>目标 / 参数摘要</dt>
            <dd>
              <code>{tool.argumentsSummary || '—'}</code>
            </dd>
          </div>
          {tool.resultPreview ? (
            <div>
              <dt>结果摘要</dt>
              <dd>{tool.resultPreview}</dd>
            </div>
          ) : null}
          {tool.errorCode || tool.errorMessage ? (
            <div>
              <dt>错误</dt>
              <dd className="danger">
                {[tool.errorCode, tool.errorMessage].filter(Boolean).join(' · ') || '—'}
              </dd>
            </div>
          ) : null}
          {hint ? (
            <div>
              <dt>审批状态</dt>
              <dd>{hint.label}</dd>
            </div>
          ) : null}
          <div>
            <dt>事件序号</dt>
            <dd>
              请求 #{tool.requestedSeq}
              {tool.finishedSeq != null ? ` · 结束 #${tool.finishedSeq}` : ' · 尚未结束'}
            </dd>
          </div>
          {tool.taskId ? (
            <div>
              <dt>关联任务</dt>
              <dd>{tool.taskId}</dd>
            </div>
          ) : null}
        </dl>
      </div>
    </details>
  )
}
