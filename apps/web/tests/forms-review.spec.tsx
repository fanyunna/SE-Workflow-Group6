// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ReviewForm } from '../src/features/discussion/ReviewForm.js'
import { makeInteraction } from './helpers.js'

function reviewInteraction() {
  return makeInteraction({
    interactionId: 'I-rev',
    kind: 'code_review',
    version: 4,
    subjectId: 'R-1',
    payload: {
      reviewId: 'R-1',
      subjectVersion: '3',
      artifactVersionLabel: 'code-v3',
      changeSetId: 'CS-2',
      canIgnoreAll: true,
      issues: [
        {
          issueId: 'I-1',
          location: 'src/server/booking.ts:42',
          title: '并发批准缺少互斥保护',
          impact: '两名管理员同时批准可能产生重复预约',
          evidence: 'approve() 未在事务内检查冲突',
          suggestion: '在事务内检查时段占用',
          severity: 'high',
          origin: 'reviewer',
        },
        {
          issueId: 'I-2',
          location: 'src/web/Calendar.tsx:76',
          title: '驳回原因没有展示给学生',
          impact: '学生不知道申请为何被驳回',
          evidence: '未渲染 reason 字段',
          suggestion: '在列表中展示驳回原因',
          severity: 'medium',
          origin: 'reviewer',
        },
      ],
    },
  })
}

describe('审查表单（ReviewForm）', () => {
  it('空勾选且空补充时禁止提交 resolve；勾选/补充后可提交 { action: resolve }', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<ReviewForm interaction={reviewInteraction()} runId="W-1" onSubmit={onSubmit} />)

    const resolveButton = screen.getByRole('button', { name: /提交并交编排器修复/ })
    expect(resolveButton).toBeDisabled()
    // 全部忽略入口始终可用（但需确认）
    expect(screen.getByRole('button', { name: /全部忽略并继续/ })).toBeEnabled()

    const issue1 = screen.getByRole('checkbox', { name: '选择问题：并发批准缺少互斥保护' })
    await user.click(issue1)
    expect(resolveButton).toBeEnabled()

    const additions = screen.getByLabelText(/补充其他问题/)
    await user.type(additions, '补充：日历刷新失败时保留用户选择')
    await user.click(resolveButton)

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({
      action: 'resolve',
      selectedIssueIds: ['I-1'],
      additions: ['补充：日历刷新失败时保留用户选择'],
    })
  })

  it('“全部忽略并继续”必须二次确认；取消不提交；确认后只提交 ignore_all（不混入勾选项）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<ReviewForm interaction={reviewInteraction()} runId="W-1" onSubmit={onSubmit} />)

    // 先勾选一个问题，验证 ignore_all 不会携带它
    await user.click(screen.getByRole('checkbox', { name: '选择问题：并发批准缺少互斥保护' }))
    const ignoreButton = screen.getByRole('button', { name: /全部忽略并继续/ })
    await user.click(ignoreButton)

    // 第一次点击只打开二次确认，不提交
    expect(onSubmit).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('忽略全部审查意见？')
    await user.click(screen.getByRole('button', { name: '返回' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onSubmit).not.toHaveBeenCalled()

    // 再次点击并确认
    await user.click(screen.getByRole('button', { name: /全部忽略并继续/ }))
    await user.click(await screen.findByRole('button', { name: '确认全部忽略' }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({ action: 'ignore_all' })
    expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty('selectedIssueIds')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('只读/历史回放时不渲染勾选框与任何处置按钮', () => {
    const onSubmit = vi.fn()
    render(<ReviewForm interaction={reviewInteraction()} runId="W-1" readOnly onSubmit={onSubmit} />)
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('button', { name: /全部忽略并继续/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /提交并/ })).toBeNull()
    expect(screen.getByText(/只读表单/)).toBeInTheDocument()
  })
})
