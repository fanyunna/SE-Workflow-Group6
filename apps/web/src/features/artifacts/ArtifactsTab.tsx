import { useEffect, useMemo, useState } from 'react'
import type { ArtifactKind, ArtifactVersionView, NodeView, RunSnapshot } from '@se-workflow/contracts'
import { ARTIFACT_KINDS } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { MarkdownDocument } from '../../components/Markdown.js'
import { Tabs } from '../../components/Tabs.js'
import { buildUrl } from '../../transport/api.js'
import { useArtifactContent, useArtifactsList } from '../../transport/queries.js'
import {
  ARTIFACT_KIND_TITLES,
  ARTIFACT_SOURCE_PHASE,
  formatDateTime,
  shortRunId,
} from '../../app/format.js'

export interface ArtifactsTabProps {
  runId: string
  snapshot: RunSnapshot
  node: NodeView | null
  readOnly: boolean
  /** 历史回放时固定到该序号；实时页为 undefined。 */
  atSeq?: number
}

const PUBLISH_STATE_TITLES: Record<string, string> = {
  published: '已发布',
  relocated: '原路径被占用，已版本化保存',
  versioned: '仅版本化保存',
}

function preferredKindForNode(node: NodeView | null): ArtifactKind[] {
  if (!node) return ['requirements', 'design', 'tasks']
  switch (node.kind) {
    case 'requirements':
    case 'requirement_review':
      return ['requirements', 'design', 'tasks']
    case 'design':
    case 'plan':
      return ['design', 'tasks', 'requirements']
    case 'task':
    case 'execution_summary':
    case 'code_review':
    case 'delivery':
      return ['tasks', 'design', 'requirements']
    default:
      return ['requirements', 'design', 'tasks']
  }
}

function publishStateTone(state: string): 'ok' | 'wait' | 'muted' {
  if (state === 'published') return 'ok'
  if (state === 'relocated') return 'wait'
  return 'muted'
}

/**
 * 产物标签：按 kind 列出各版本，只读 Markdown 阅读（目录定位 + 版本切换 + 下载）。
 * 不提供编辑、保存、重写按钮；未生成时显示来源阶段与“等待生成”。
 * 历史回放使用快照中截至 asOfSeq 的产物列表，正文请求带 atSeq。
 */
export function ArtifactsTab({ runId, snapshot, node, readOnly, atSeq }: ArtifactsTabProps) {
  const liveQuery = useArtifactsList(runId, !readOnly && atSeq == null)
  const snapshotItems = useMemo(
    () => [...snapshot.artifacts.requirements, ...snapshot.artifacts.design, ...snapshot.artifacts.tasks],
    [snapshot.artifacts],
  )
  const items: ArtifactVersionView[] = readOnly || atSeq != null ? snapshotItems : (liveQuery.data ?? snapshotItems)
  const availableKinds = ARTIFACT_KINDS.filter((k) => items.some((v) => v.kind === k))

  const [pickedKind, setPickedKind] = useState<ArtifactKind | null>(null)
  const [pickedVersionId, setPickedVersionId] = useState<string | null>(null)

  useEffect(() => {
    setPickedKind(null)
    setPickedVersionId(null)
  }, [runId, node?.nodeId])

  const kind: ArtifactKind =
    pickedKind && availableKinds.includes(pickedKind)
      ? pickedKind
      : (preferredKindForNode(node).find((k) => availableKinds.includes(k)) ?? availableKinds[0] ?? 'requirements')

  const versions = useMemo(
    () => items.filter((v) => v.kind === kind).slice().sort((a, b) => a.versionNo - b.versionNo),
    [items, kind],
  )
  const selectedVersion =
    versions.find((v) => v.versionId === pickedVersionId) ?? versions[versions.length - 1] ?? null

  useEffect(() => {
    if (selectedVersion && pickedVersionId && selectedVersion.versionId !== pickedVersionId) {
      setPickedVersionId(null)
    }
  }, [selectedVersion, pickedVersionId])

  const contentQuery = useArtifactContent(
    runId,
    selectedVersion?.artifactId ?? selectedVersion?.kind ?? null,
    selectedVersion?.versionId ?? null,
    atSeq,
  )

  const tabs = ARTIFACT_KINDS.map((k) => ({
    id: k,
    label: ARTIFACT_KIND_TITLES[k],
    badge: items.filter((v) => v.kind === k).length || undefined,
    icon: 'file' as const,
  }))

  const downloadUrl = selectedVersion
    ? buildUrl(`/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(selectedVersion.artifactId)}/versions/${encodeURIComponent(selectedVersion.versionId)}`, {
        atSeq,
        download: 1,
      })
    : '#'

  return (
    <div className="artifacts-tab">
      <Tabs
        tabs={tabs}
        value={kind}
        onChange={(next) => {
          setPickedKind(next)
          setPickedVersionId(null)
        }}
        ariaLabel="产物类型"
        idPrefix={`artifact-kind-${runId}`}
      />
      {!readOnly && atSeq == null && liveQuery.isError ? (
        <ErrorBanner error={liveQuery.error} title="产物列表加载失败，已回退到快照中的版本" onRetry={() => void liveQuery.refetch()} compact />
      ) : null}

      {versions.length === 0 ? (
        <EmptyState icon="file" title={`尚未生成${ARTIFACT_KIND_TITLES[kind]}`}>
          <p>
            该产物由「{ARTIFACT_SOURCE_PHASE[kind].title}」阶段生成，当前<strong>等待生成</strong>。
            {atSeq != null ? ` 截至事件 #${atSeq} 尚未发布该产物。` : ' 发布后会自动出现在这里。'}
          </p>
          {readOnly ? <p className="hint">历史回放只读取当时已发布的版本，不会读取当前工作区文件补齐。</p> : null}
        </EmptyState>
      ) : (
        <>
          <div className="artifact-toolbar">
            <div className="field inline-field">
              <label htmlFor={`artifact-version-${runId}`}>版本</label>
              <select
                id={`artifact-version-${runId}`}
                value={selectedVersion?.versionId ?? ''}
                onChange={(event) => setPickedVersionId(event.target.value || null)}
              >
                {versions.map((v) => (
                  <option key={v.versionId} value={v.versionId}>
                    {v.versionLabel} · v{v.versionNo} · {formatDateTime(v.createdAt)}
                  </option>
                ))}
              </select>
            </div>
            <div className="artifact-actions">
              <span className="hint">
                <Icon name="lock" /> 只读文档 · 不提供编辑/保存/重写
              </span>
              {selectedVersion ? (
                <a
                  className="btn sm"
                  href={downloadUrl}
                  download={`${kind}-${selectedVersion.versionLabel}.md`}
                  aria-label={`下载 ${selectedVersion.versionLabel}`}
                >
                  <Icon name="download" />
                  <span>下载</span>
                </a>
              ) : null}
            </div>
          </div>

          {selectedVersion ? (
            <div className="artifact-meta">
              <div className="row wrap">
                <b>{selectedVersion.title || selectedVersion.versionLabel}</b>
                <span className={`tag tone-${publishStateTone(selectedVersion.publishState)}`}>
                  <Icon name="check" /> {PUBLISH_STATE_TITLES[selectedVersion.publishState] ?? selectedVersion.publishState}
                </span>
                <span className="tag tone-muted">
                  <Icon name="file" /> {selectedVersion.path || '—'}
                </span>
                {selectedVersion.sourceVersion ? (
                  <span className="tag tone-muted">来源 {selectedVersion.sourceVersion}</span>
                ) : null}
                <span className="tag tone-muted" title={selectedVersion.hash}>
                  哈希 {shortRunId(selectedVersion.hash)}
                </span>
                <span className="tag tone-muted">发布 #{selectedVersion.publishedSeq}</span>
              </div>
              <small className="hint">
                版本 {selectedVersion.versionLabel} · 发布 {formatDateTime(selectedVersion.createdAt)}
                {selectedVersion.parentVersionId ? ` · 父版本 ${selectedVersion.parentVersionId}` : ''}
              </small>
            </div>
          ) : null}

          {contentQuery.isPending ? <LoadingBlock label="加载文档正文…" /> : null}
          {contentQuery.isError ? (
            <ErrorBanner
              error={contentQuery.error}
              title="文档正文加载失败"
              onRetry={() => void contentQuery.refetch()}
            />
          ) : null}
          {contentQuery.isSuccess ? (
            contentQuery.data.content?.trim() ? (
              <MarkdownDocument content={contentQuery.data.content} />
            ) : (
              <EmptyState icon="file" title="文档正文为空">
                该版本没有可显示的正文内容。
              </EmptyState>
            )
          ) : null}
        </>
      )}
    </div>
  )
}
