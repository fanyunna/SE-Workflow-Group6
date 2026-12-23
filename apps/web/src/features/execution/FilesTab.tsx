import { useEffect, useMemo, useState } from 'react'
import type { ChangeFileSummary, ChangeSetView, NodeView, RunSnapshot } from '@se-workflow/contracts'
import { EmptyState, ErrorBanner, LoadingBlock } from '../../components/Feedback.js'
import { Icon } from '../../components/icons.js'
import { StatusIcon } from '../../components/Status.js'
import {
  changeSourceTitle,
  changeTypeTitle,
  changeTypeTone,
  formatBytes,
  formatDateTime,
  truncate,
} from '../../app/format.js'
import { useChangeDetail, useChanges } from '../../transport/queries.js'

export interface FilesTabProps {
  runId: string
  snapshot: RunSnapshot
  node: NodeView | null
  readOnly: boolean
  /** 历史回放时固定到该序号；实时页为 undefined。 */
  atSeq?: number
}

const COUNT_LABELS: Array<{ key: keyof ChangeSetView['counts']; label: string; tone: string }> = [
  { key: 'added', label: '新增', tone: 'ok' },
  { key: 'modified', label: '修改', tone: 'info' },
  { key: 'deleted', label: '删除', tone: 'err' },
  { key: 'renamed', label: '重命名', tone: 'info' },
  { key: 'binary', label: '二进制', tone: 'muted' },
  { key: 'unconfirmed', label: '待确认', tone: 'wait' },
]

function diffLineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) return 'diff-meta'
  if (line.startsWith('@@')) return 'diff-hunk'
  if (line.startsWith('+')) return 'diff-add'
  if (line.startsWith('-')) return 'diff-del'
  return 'diff-ctx'
}

function DiffBlock({ diff }: { diff: string }) {
  const lines = diff.split(/\r?\n/)
  return (
    <pre className="diff-block" tabIndex={0} aria-label="文本差异">
      {lines.map((line, index) => (
        <span key={index} className={`diff-line ${diffLineClass(line)}`}>
          {line || ' '}
          {'\n'}
        </span>
      ))}
    </pre>
  )
}

function ChangeSetBadge({ changeSet }: { changeSet: ChangeSetView }) {
  return (
    <div className="changeset-meta">
      <div className="row wrap">
        <b>变更集 #{changeSet.versionNo}</b>
        {changeSet.label ? <span className="tag tone-muted">{changeSet.label}</span> : null}
        <span className={`tag tone-${changeSet.complete ? 'ok' : 'wait'}`}>
          <StatusIcon tone={changeSet.complete ? 'ok' : 'wait'} />
          {changeSet.complete ? '扫描完整' : '最终差异不完整'}
        </span>
        <span className="hint">扫描于 {formatDateTime(changeSet.scannedAt)}</span>
        {changeSet.baselineHead ? <span className="hint">基线 {changeSet.baselineHead.slice(0, 8)}</span> : null}
      </div>
      <div className="row wrap changeset-counts">
        {COUNT_LABELS.filter((c) => (changeSet.counts[c.key] ?? 0) > 0).map((c) => (
          <span key={c.key} className={`tag tone-${c.tone}`} data-count-key={c.key}>
            <StatusIcon tone={c.tone as 'ok' | 'wait' | 'err' | 'info' | 'muted'} />
            {c.label} {changeSet.counts[c.key]}
          </span>
        ))}
        {Object.values(changeSet.counts).every((n) => !n) ? <span className="hint">没有文件变化</span> : null}
      </div>
    </div>
  )
}

function fileTags(file: ChangeFileSummary) {
  return (
    <span className="row wrap file-tags">
      <span className={`tag tone-${changeTypeTone(file.changeType)}`} data-change-type={file.changeType}>
        <StatusIcon tone={changeTypeTone(file.changeType)} />
        {changeTypeTitle(file.changeType)}
      </span>
      <span className="tag tone-muted">{changeSourceTitle(file.source)}</span>
      {file.binary ? (
        <span className="tag tone-muted">
          <Icon name="file" /> 二进制
        </span>
      ) : null}
      {file.truncated ? (
        <span className="tag tone-wait">
          <Icon name="alert" /> 已截断
        </span>
      ) : null}
    </span>
  )
}

/**
 * 文件标签：变更集列表 + 文件清单 + 单文件差异（只读）。
 * 空态为“尚无已记录差异”；新增/修改/删除/重命名/二进制/截断/来源均有文字标注。
 * 历史回放时变更集与差异请求都带 atSeq。
 */
export function FilesTab({ runId, snapshot, node, readOnly, atSeq }: FilesTabProps) {
  const changesQuery = useChanges(runId, atSeq)
  const changeSets = useMemo(
    () => (changesQuery.data ?? []).slice().sort((a, b) => a.versionNo - b.versionNo),
    [changesQuery.data],
  )
  const [pickedChangeSetId, setPickedChangeSetId] = useState<string | null>(null)
  const [pickedFileId, setPickedFileId] = useState<string | null>(null)

  useEffect(() => {
    setPickedFileId(null)
  }, [runId, node?.nodeId, pickedChangeSetId])

  const selectedChangeSet =
    changeSets.find((c) => c.changeSetId === pickedChangeSetId) ?? changeSets[changeSets.length - 1] ?? null

  const selectedFile: ChangeFileSummary | null =
    selectedChangeSet?.files.find((f) => f.fileId === pickedFileId) ?? null

  const detailQuery = useChangeDetail(runId, selectedChangeSet?.changeSetId ?? null, pickedFileId, atSeq)

  if (changesQuery.isPending) {
    return <LoadingBlock label="加载文件变更…" />
  }
  if (changesQuery.isError) {
    return (
      <ErrorBanner error={changesQuery.error} title="文件变更加载失败" onRetry={() => void changesQuery.refetch()} />
    )
  }

  return (
    <div className="files-tab">
      {atSeq != null ? (
        <p className="hint readonly-note">
          <Icon name="lock" /> 截至事件 #{atSeq} 的已记录差异；不会用当前工作区文件补齐过去。
        </p>
      ) : null}
      {changeSets.length === 0 ? (
        <EmptyState icon="branch" title="尚无已记录差异">
          <p>运行开始后的首次检查点会记录文件清单与文本差异；未到检查点时不会显示当前目录内容。</p>
          <p className="hint">取消或失败也可能保留已生效的改动，请查看最后一次差异记录。</p>
        </EmptyState>
      ) : (
        <>
          <div className="changeset-bar">
            <div className="field inline-field">
              <label htmlFor={`changeset-select-${runId}`}>变更集</label>
              <select
                id={`changeset-select-${runId}`}
                value={selectedChangeSet?.changeSetId ?? ''}
                onChange={(event) => {
                  setPickedChangeSetId(event.target.value || null)
                  setPickedFileId(null)
                }}
              >
                {changeSets.map((c) => (
                  <option key={c.changeSetId} value={c.changeSetId}>
                    #{c.versionNo} {c.label ? `· ${c.label}` : ''} · {formatDateTime(c.scannedAt)}
                  </option>
                ))}
              </select>
            </div>
            {selectedChangeSet ? <ChangeSetBadge changeSet={selectedChangeSet} /> : null}
          </div>

          {selectedChangeSet && selectedChangeSet.files.length === 0 ? (
            <EmptyState icon="branch" title="该变更集没有文件变化">
              此检查点扫描到的文件清单为空。
            </EmptyState>
          ) : null}

          {selectedChangeSet && selectedChangeSet.files.length > 0 && !pickedFileId ? (
            <ul className="file-list" aria-label="变更文件清单">
              {selectedChangeSet.files.map((file) => (
                <li key={file.fileId}>
                  <button
                    type="button"
                    className="file-row"
                    data-file-id={file.fileId}
                    onClick={() => setPickedFileId(file.fileId)}
                  >
                    <span className="file-row-main">
                      <span className="file-path">
                        <Icon name="file" />
                        <b>{file.path}</b>
                        {file.changeType === 'renamed' && file.oldPath ? (
                          <small>（原路径 {file.oldPath}）</small>
                        ) : null}
                      </span>
                      {fileTags(file)}
                    </span>
                    <span className="file-size hint">
                      {formatBytes(file.oldSize)} → {formatBytes(file.newSize)}
                    </span>
                    <Icon name="right" className="ico file-go" />
                  </button>
                </li>
              ))}
            </ul>
          ) : null}

          {selectedChangeSet && selectedFile ? (
            <div className="file-detail">
              <div className="row between wrap file-detail-head">
                <div className="row wrap">
                  <button type="button" className="btn sm" onClick={() => setPickedFileId(null)}>
                    <Icon name="left" />
                    <span>返回文件清单</span>
                  </button>
                  <b className="file-path">
                    <Icon name="file" /> {selectedFile.path}
                  </b>
                  {fileTags(selectedFile)}
                </div>
                <span className="hint">变更集 #{selectedChangeSet.versionNo}</span>
              </div>
              {selectedFile.oldPath ? (
                <p className="hint">
                  重命名自：<code>{selectedFile.oldPath}</code>
                </p>
              ) : null}

              {detailQuery.isPending ? <LoadingBlock label="加载文件差异…" /> : null}
              {detailQuery.isError ? (
                <ErrorBanner
                  error={detailQuery.error}
                  title="文件差异加载失败"
                  onRetry={() => void detailQuery.refetch()}
                />
              ) : null}
              {detailQuery.isSuccess ? (
                <FileDiffBody
                  detail={detailQuery.data.file}
                  summary={selectedFile}
                />
              ) : null}
            </div>
          ) : null}

          {selectedChangeSet && !selectedFile && pickedFileId ? (
            <p className="hint">未找到该文件记录，请返回文件清单重新选择。</p>
          ) : null}
        </>
      )}
    </div>
  )
}

function FileDiffBody({
  detail,
  summary,
}: {
  detail?: {
    fileId: string
    path: string
    changeType: string
    diff?: string
    oldContent?: string
    newContent?: string
    missingReason?: string
    binary?: boolean
    truncated?: boolean
  }
  summary: ChangeFileSummary
}) {
  if (!detail) {
    return (
      <EmptyState icon="file" title="未获取到该文件的差异记录">
        服务端可能尚未记录该文件的文本差异，请稍后重试或查看文件清单中的来源与状态。
      </EmptyState>
    )
  }
  const binary = detail.binary ?? summary.binary
  const truncated = detail.truncated ?? summary.truncated
  return (
    <div className="diff-wrap">
      {detail.missingReason ? (
        <div className="warn-box">
          <b>无法完整显示差异：</b>
          {detail.missingReason}
        </div>
      ) : null}
      {truncated ? (
        <p className="hint">
          <Icon name="alert" /> 差异或正文超出记录上限，已截断显示。
        </p>
      ) : null}
      {binary ? (
        <div className="padded">
          <b>二进制文件</b>
          <p className="hint">
            不显示文本差异；大小 {formatBytes(summary.oldSize)} → {formatBytes(summary.newSize)}，来源：
            {changeSourceTitle(summary.source)}。
          </p>
        </div>
      ) : detail.diff ? (
        <>
          <div className="row between wrap">
            <span className="hint">
              <Icon name="branch" /> 文本差异（只读）
            </span>
            <span className="hint">
              <span className="diff-legend diff-add">+ 新增</span>
              <span className="diff-legend diff-del">- 删除</span>
            </span>
          </div>
          <DiffBlock diff={detail.diff} />
        </>
      ) : detail.oldContent != null || detail.newContent != null ? (
        <div className="diff-split">
          {detail.oldContent != null ? (
            <div>
              <h4>变更前</h4>
              <pre className="diff-block" tabIndex={0}>
                {detail.oldContent}
              </pre>
            </div>
          ) : null}
          {detail.newContent != null ? (
            <div>
              <h4>{detail.oldContent != null ? '变更后' : '新增内容'}</h4>
              <pre className="diff-block" tabIndex={0}>
                {detail.newContent}
              </pre>
            </div>
          ) : null}
        </div>
      ) : (
        <EmptyState icon="file" title="该文件未记录可用文本差异">
          {detail.missingReason ? '' : '可能为二进制、超限或未保存正文；请查看文件清单中的来源与状态。'}
        </EmptyState>
      )}
      <div className="row wrap file-detail-foot">
        <span className={`tag tone-${changeTypeTone(detail.changeType)}`}>
          {changeTypeTitle(detail.changeType)}
        </span>
        <span className="tag tone-muted">来源：{changeSourceTitle(summary.source)}</span>
        <span className="hint">文件 {truncate(detail.path, 80)}</span>
      </div>
    </div>
  )
}
