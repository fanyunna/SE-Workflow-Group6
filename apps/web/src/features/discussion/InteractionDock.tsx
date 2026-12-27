import { useEffect, useMemo, useRef, useState } from 'react'
import type { InteractionView, NodeDetailView, RunSnapshot } from '@se-workflow/contracts'
import { ApiError } from '../../transport/api.js'
import { useAnswerInteraction } from '../../transport/mutations.js'
import { useProposals } from '../../transport/queries.js'
import { useAppStore } from '../../transport/store.js'
import { DockDivider } from './DockDivider.js'
import { InteractionPanel } from './InteractionPanel.js'
import {
  INTERACTION_DRAFT_FIELDS,
  buildProposalBatches,
  findLatestProposalFeedback,
  interactionDraftKey,
  interactionKindLabel,
  proposalContentsFromBatches,
} from './interactions.js'

export interface InteractionDockProps {
  runId: string
  snapshot: RunSnapshot
}

/**
 * 运行页底部待办 Dock：展示当前 open 的表单（可同时多个，按顺序排列）。
 * 提交前校验：快照属于当前 run、表单仍为 open、版本未变化；expectedVersion 使用 interaction.version。
 */
export function InteractionDock({ runId, snapshot }: InteractionDockProps) {
  const open = useMemo(
    () => (snapshot.interactions ?? []).filter((i) => i.state === 'open').sort((a, b) => a.openedSeq - b.openedSeq),
    [snapshot.interactions],
  )
  const hasProposal = open.some((i) => i.kind === 'proposal')
  const proposalsQuery = useProposals(runId, hasProposal)
  const batches = useMemo(
    () => buildProposalBatches(proposalsQuery.data, snapshot),
    [proposalsQuery.data, snapshot],
  )
  const contents = useMemo(
    () => (batches.length > 0 ? proposalContentsFromBatches(batches) : undefined),
    [batches],
  )
  const feedbackSource = useMemo(() => findLatestProposalFeedback(snapshot.interactions), [snapshot.interactions])
  const contentHint =
    hasProposal && proposalsQuery.isError
      ? '完整方案正文加载失败，当前仅显示摘要；可稍后重试。'
      : undefined

  const mutation = useAnswerInteraction(runId)
  const clearDraft = useAppStore((s) => s.clearDraft)
  const showToast = useAppStore((s) => s.showToast)
  const [errorState, setErrorState] = useState<{ interactionId: string; error: unknown } | null>(null)
  const [submittingId, setSubmittingId] = useState<string | null>(null)
  const dockRef = useRef<HTMLDivElement | null>(null)
  // 新表单/新批次打开时把待办 Dock 滚回顶部：否则会停留在上一批的滚动位置，错过新内容开头。
  const openKey = open.map((i) => `${i.interactionId}:${i.version}`).join('|')
  useEffect(() => {
    if (dockRef.current) dockRef.current.scrollTop = 0
  }, [openKey])

  if (open.length === 0) return null

  const handleSubmit = (interaction: InteractionView, payload: Record<string, unknown>) => {
    // 运行 ID 校验：快照必须对应当前 run，且该表单仍存在于当前快照中并处于 open。
    if (snapshot.runId !== runId) {
      setErrorState({
        interactionId: interaction.interactionId,
        error: new ApiError({
          code: 'STALE_INTERACTION',
          message: '当前快照与运行不匹配，已停止提交并等待重新加载。',
          status: 409,
          requestId: '-',
        }),
      })
      return
    }
    const live = snapshot.interactions.find((i) => i.interactionId === interaction.interactionId)
    if (!live || live.state !== 'open' || live.version !== interaction.version || live.kind !== interaction.kind) {
      setErrorState({
        interactionId: interaction.interactionId,
        error: new ApiError({
          code: 'STALE_INTERACTION',
          message: '该表单已被处理或已更新版本，请核对最新内容后重新填写。',
          status: 409,
          requestId: '-',
        }),
      })
      return
    }
    const hasValue = Object.values(payload).some((value) => {
      if (value == null) return false
      if (typeof value === 'string') return value.trim().length > 0
      if (Array.isArray(value)) return value.length > 0
      if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length > 0
      return true
    })
    if (!hasValue) {
      setErrorState({
        interactionId: interaction.interactionId,
        error: new ApiError({
          code: 'VALIDATION_ERROR',
          message: '表单内容为空，请填写后再提交。',
          status: 400,
          requestId: '-',
        }),
      })
      return
    }
    setErrorState(null)
    setSubmittingId(interaction.interactionId)
    mutation.mutate(
      {
        interactionId: interaction.interactionId,
        kind: interaction.kind,
        expectedVersion: interaction.version,
        payload,
      },
      {
        onSuccess: () => {
          setSubmittingId(null)
          for (const field of INTERACTION_DRAFT_FIELDS) {
            clearDraft(interactionDraftKey(runId, interaction.interactionId, field))
          }
          showToast(`${interactionKindLabel(interaction.kind)}已提交`)
        },
        onError: (error) => {
          setSubmittingId(null)
          setErrorState({ interactionId: interaction.interactionId, error })
        },
      },
    )
  }

  const paused = snapshot.status === 'paused' || snapshot.status === 'pausing'
  return (
    <>
      <DockDivider page="run" />
      <div className="dock" id="interaction-dock" aria-label="待处理表单" ref={dockRef}>
        {paused ? (
          <p className="warn-box" role="status">
            <b>运行已暂停：</b>请先在顶栏恢复运行，再提交表单；暂停期间提交会被服务端拒绝（409）。你的草稿仍保留在本页。
          </p>
        ) : null}
        {open.map((interaction, index) => (
          <InteractionPanel
            key={`${interaction.interactionId}:${interaction.version}`}
            interaction={interaction}
            runId={runId}
            contents={contents}
            contentHint={contentHint}
            batches={batches}
            feedbackSource={feedbackSource}
            reviews={snapshot.reviews}
            paused={paused}
            submitting={submittingId === interaction.interactionId}
            error={errorState?.interactionId === interaction.interactionId ? errorState.error : undefined}
            headingPrefix={open.length > 1 ? `待办 ${index + 1}/${open.length}` : undefined}
            onSubmit={(payload) => handleSubmit(interaction, payload)}
          />
        ))}
      </div>
    </>
  )
}

export interface HistoryInteractionDockProps {
  runId: string
  snapshot: RunSnapshot
  page?: 'run' | 'history'
  nodeDetail?: NodeDetailView | null
}

/**
 * 历史详情底部只读待办区：当时仍 open 的表单 + 当前选中节点相关用户操作。
 * 只读展示，不渲染任何回答/裁决/审批按钮。
 */
export function HistoryInteractionDock({ runId, snapshot, nodeDetail, page = 'history' }: HistoryInteractionDockProps) {
  const items = useMemo(() => {
    const map = new Map<string, InteractionView>()
    for (const interaction of snapshot.interactions ?? []) {
      if (interaction.state === 'open') map.set(interaction.interactionId, interaction)
    }
    for (const interaction of nodeDetail?.interactions ?? []) {
      map.set(interaction.interactionId, interaction)
    }
    return Array.from(map.values()).sort((a, b) => a.openedSeq - b.openedSeq)
  }, [snapshot.interactions, nodeDetail])
  const hasProposal = items.some((i) => i.kind === 'proposal')
  // 历史只读：按 as-of 时刻拉取当时方案正文（后端支持 /proposals?atSeq）；不请求当前工作区文件。
  const atSeq = snapshot.asOfSeq
  const proposalsQuery = useProposals(runId, hasProposal, atSeq)
  const batches = useMemo(
    () => buildProposalBatches(proposalsQuery.data, snapshot),
    [proposalsQuery.data, snapshot],
  )
  const contents = useMemo(
    () => (batches.length > 0 ? proposalContentsFromBatches(batches) : undefined),
    [batches],
  )
  const feedbackSource = useMemo(() => findLatestProposalFeedback(snapshot.interactions), [snapshot.interactions])
  const contentHint =
    hasProposal && proposalsQuery.isError
      ? '当时方案完整正文加载失败，当前仅显示摘要/preview；可稍后重试。'
      : undefined
  if (items.length === 0) return null
  return (
    <>
      <DockDivider page={page} />
      <div className="dock readonly-dock" id="history-interaction-dock" aria-label="当时的待办与用户操作（只读）">
        {items.map((interaction) => (
          <InteractionPanel
            key={interaction.interactionId}
            interaction={interaction}
            runId={runId}
            readOnly
            contents={contents}
            contentHint={contentHint}
            batches={batches}
            feedbackSource={feedbackSource}
            reviews={snapshot.reviews}
            onSubmit={() => {
              /* 只读回放：不提交任何回答 */
            }}
          />
        ))}
      </div>
    </>
  )
}
