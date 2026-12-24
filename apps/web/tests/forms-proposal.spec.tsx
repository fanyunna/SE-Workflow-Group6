// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ProposalForm } from '../src/features/discussion/ProposalForm.js'
import { makeInteraction } from './helpers.js'

const proposalInteraction = makeInteraction({
  interactionId: 'I-prop',
  kind: 'proposal',
  version: 3,
})

describe('方案选择表单（ProposalForm）', () => {
  it('选择与反馈互斥：空反馈禁用；选择会清空意见；填写意见会取消选择', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<ProposalForm interaction={proposalInteraction} runId="W-1" onSubmit={onSubmit} />)

    const confirmButton = screen.getByRole('button', { name: /确认选择/ })
    const feedbackButton = screen.getByRole('button', { name: /提交意见，重新提案/ })
    const feedback = screen.getByLabelText('对方案的意见') as HTMLTextAreaElement

    // 未选择且空反馈：两个提交入口都禁用
    expect(confirmButton).toBeDisabled()
    expect(feedbackButton).toBeDisabled()

    const selectA = screen.getByRole('button', { name: '选择此方案：按设备预约' })
    await user.click(selectA)
    expect(selectA).toHaveAttribute('aria-pressed', 'true')
    expect(confirmButton).toBeEnabled()
    expect(feedbackButton).toBeDisabled()

    // 填写意见 → 自动取消方案选择，确认选择重新禁用、反馈提交启用
    await user.type(feedback, '希望增加候补队列')
    expect(selectA).toHaveAttribute('aria-pressed', 'false')
    expect(confirmButton).toBeDisabled()
    expect(feedbackButton).toBeEnabled()

    await user.click(feedbackButton)
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({ action: 'feedback', text: '希望增加候补队列' })
  })

  it('已选择方案时确认选择只提交 select；选择会清空已填写的意见（互斥）', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    render(<ProposalForm interaction={proposalInteraction} runId="W-1" onSubmit={onSubmit} />)

    const feedback = screen.getByLabelText('对方案的意见') as HTMLTextAreaElement
    await user.type(feedback, '先写一点意见')
    expect(screen.getByRole('button', { name: /提交意见，重新提案/ })).toBeEnabled()

    // 填写意见后点击选择方案：意见被清空、选择生效
    const selectB = screen.getByRole('button', { name: '选择此方案：课程优先排期' })
    await user.click(selectB)
    expect(selectB).toHaveAttribute('aria-pressed', 'true')
    expect(feedback).toHaveValue('')
    expect(screen.getByRole('button', { name: /提交意见，重新提案/ })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: /确认选择/ }))
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit).toHaveBeenCalledWith({ action: 'select', proposalId: 'P2' })
    expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty('text')
  })

  it('只读/历史回放时不渲染任何选择或反馈控件', () => {
    const onSubmit = vi.fn()
    render(<ProposalForm interaction={proposalInteraction} runId="W-1" readOnly onSubmit={onSubmit} />)
    expect(screen.queryByRole('button', { name: /选择此方案/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /确认选择/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /提交意见/ })).toBeNull()
    expect(screen.queryByLabelText('对方案的意见')).toBeNull()
    expect(screen.getByText(/只读回放/)).toBeInTheDocument()
  })
})
