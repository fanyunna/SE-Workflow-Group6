// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Markdown } from '../src/components/Markdown.js'
import { FilePreviewProvider } from '../src/features/files/FilePreview.js'
import { formatLineRange, parseFileRef } from '../src/features/files/fileRef.js'
import { HistoryDetailPage } from '../src/features/history/HistoryDetailPage.js'
import type { NodeDetailView } from '@se-workflow/contracts'
import {
  findCalls,
  installFetchMock,
  jsonResponse,
  makeNode,
  makeSnapshot,
  renderWithApp,
  sessionRoute,
} from './helpers.js'

describe('工作区文件引用解析（E）', () => {
  it('相对路径 / 行号 / 行号范围 / ./ 前缀 / 链接锚点；拒绝协议、绝对路径、越界与普通单词', () => {
    expect(parseFileRef('src/foo.ts')).toEqual({ path: 'src/foo.ts', raw: 'src/foo.ts' })
    expect(parseFileRef('docs/requirements.md:12')).toEqual({
      path: 'docs/requirements.md',
      startLine: 12,
      endLine: 12,
      raw: 'docs/requirements.md:12',
    })
    expect(parseFileRef('src/a.ts:12-20')).toEqual({
      path: 'src/a.ts',
      startLine: 12,
      endLine: 20,
      raw: 'src/a.ts:12-20',
    })
    expect(parseFileRef('./src/a.ts:3')).toMatchObject({ path: 'src/a.ts', startLine: 3, endLine: 3 })
    expect(parseFileRef('docs/requirements.md#范围')).toMatchObject({ path: 'docs/requirements.md' })
    expect(parseFileRef('  docs/requirements.md:4  ')).toMatchObject({ path: 'docs/requirements.md', startLine: 4 })
    // 范围倒置时归一为单行
    expect(parseFileRef('src/a.ts:20-12')).toMatchObject({ path: 'src/a.ts', startLine: 20, endLine: 20 })

    // 非工作区文件引用
    for (const bad of [
      'https://example.com/a.ts',
      'http://example.com/a.ts:1',
      'mailto:a@b.c',
      '#anchor',
      '/abs/path/src/a.ts',
      '~/src/a.ts',
      '../outside/a.ts',
      'src/../a.ts',
      'v1.2',
      'foo()',
      'README',
      'a/b',
      'src/a.ts:0',
      '',
      null,
      undefined,
    ]) {
      expect(parseFileRef(bad as string | null | undefined)).toBeNull()
    }
    expect(formatLineRange({ startLine: 12 })).toBe('第 12 行')
    expect(formatLineRange({ startLine: 12, endLine: 12 })).toBe('第 12 行')
    expect(formatLineRange({ startLine: 12, endLine: 20 })).toBe('第 12–20 行')
    expect(formatLineRange({})).toBe('')
  })
})

describe('Markdown 文件引用回调（E）', () => {
  const content = [
    '请检查 `src/foo.ts`、`docs/requirements.md:12` 与 `src/a.ts:12-20`。',
    '',
    '另见 [需求文档](docs/requirements.md:3) 与 [外链](https://example.com/x)。',
    '',
    '非文件行内代码 `foo()` 与 `v1.2` 保持不变。',
  ].join('\n')

  it('仅在提供回调时启用：行内代码与相对链接触发回调并解析行号；代码块/普通文本不触发', async () => {
    const user = userEvent.setup()
    const onFileRef = vi.fn()
    const { unmount } = render(<Markdown content={content} onFileRef={onFileRef} />)

    const inline = screen.getByRole('button', { name: 'src/foo.ts' })
    const withLine = screen.getByRole('button', { name: 'docs/requirements.md:12' })
    const withRange = screen.getByRole('button', { name: 'src/a.ts:12-20' })
    const link = screen.getByRole('button', { name: '需求文档' })
    await user.click(inline)
    await user.click(withLine)
    await user.click(withRange)
    await user.click(link)

    expect(onFileRef.mock.calls.map((call) => call[0])).toEqual([
      { path: 'src/foo.ts', raw: 'src/foo.ts' },
      { path: 'docs/requirements.md', startLine: 12, endLine: 12, raw: 'docs/requirements.md:12' },
      { path: 'src/a.ts', startLine: 12, endLine: 20, raw: 'src/a.ts:12-20' },
      { path: 'docs/requirements.md', startLine: 3, endLine: 3, raw: 'docs/requirements.md:3' },
    ])
    // 外链保持普通新窗口链接；非文件行内代码不是按钮
    expect(screen.getByRole('link', { name: '外链' })).toHaveAttribute('href', 'https://example.com/x')
    expect(screen.queryByRole('button', { name: 'foo()' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'v1.2' })).toBeNull()
    unmount()

    // 围栏代码块中的路径不变成文件引用按钮
    const block = ['```ts', 'src/foo.ts', '```'].join('\n')
    const blockSpy = vi.fn()
    render(<Markdown content={block} onFileRef={blockSpy} />)
    expect(screen.queryByRole('button', { name: 'src/foo.ts' })).toBeNull()
    expect(blockSpy).not.toHaveBeenCalled()
  })

  it('未提供回调（也无页面 Provider）时不启用文件引用，仅保留普通文本/代码', () => {
    render(<Markdown content={content} />)
    expect(screen.queryByRole('button', { name: 'src/foo.ts' })).toBeNull()
    expect(screen.queryByRole('button', { name: '需求文档' })).toBeNull()
    // 相对链接未启用时不渲染可点击 href
    expect(screen.queryByRole('link', { name: '需求文档' })).toBeNull()
    expect(screen.getByText('src/foo.ts')).toBeInTheDocument()
  })
})

const previewPayload = {
  path: 'src/a.ts',
  content: 'const a = 1\nconst b = 2',
  lineCount: 20,
  startLine: 12,
  endLine: 13,
  truncated: true,
  hash: 'sha256-abc',
}

function installPreviewRoutes() {
  return installFetchMock([
    sessionRoute,
    {
      method: 'GET',
      path: '/api/v1/runs/W-1/files/preview',
      handler: ({ url }) =>
        jsonResponse({
          ...previewPayload,
          path: url.searchParams.get('path') ?? previewPayload.path,
        }),
    },
  ])
}

describe('只读文件预览（E）', () => {
  it('运行页 live：点击引用请求 /files/preview（带 path/startLine/endLine），展示行号、高亮目标行、截断提示并可关闭', async () => {
    const user = userEvent.setup()
    const { calls } = installPreviewRoutes()
    renderWithApp(
      <FilePreviewProvider runId="W-1" mode="live">
        <Markdown content="请查看 `src/a.ts:12-13`。" />
      </FilePreviewProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'src/a.ts:12-13' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: /文件预览：src\/a\.ts（第 12–13 行）/ })).toBeInTheDocument()
    await waitFor(() => {
      const call = calls.find((c) => c.url.pathname === '/api/v1/runs/W-1/files/preview')
      expect(call).toBeTruthy()
      expect(call!.url.searchParams.get('path')).toBe('src/a.ts')
      expect(call!.url.searchParams.get('startLine')).toBe('12')
      expect(call!.url.searchParams.get('endLine')).toBe('13')
    })
    // 行号显示：12、13；目标行高亮
    expect(await within(dialog).findByText('const a = 1')).toBeInTheDocument()
    expect(within(dialog).getByText('const b = 2')).toBeInTheDocument()
    const line12 = dialog.querySelector<HTMLElement>('.file-line[data-line="12"]')
    const line13 = dialog.querySelector<HTMLElement>('.file-line[data-line="13"]')
    expect(line12).toHaveClass('target')
    expect(line13).toHaveClass('target')
    expect(line12).toHaveAttribute('data-target', 'true')
    expect(within(dialog).getByText('12')).toBeInTheDocument()
    expect(within(dialog).getByText('13')).toBeInTheDocument()
    // 截断提示与行数/范围
    expect(within(dialog).getByText(/内容较长已被截断/)).toBeInTheDocument()
    expect(within(dialog).getByText(/共 20 行/)).toBeInTheDocument()
    const meta = dialog.querySelector<HTMLElement>('.file-preview-meta')!
    expect(meta).not.toBeNull()
    expect(within(meta).getByText(/显示第 12–13 行/)).toBeInTheDocument()

    // 关闭
    await user.click(within(dialog).getByRole('button', { name: '关闭' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('历史模式：不请求 /files/preview，提示“历史回放不读取当前工作区文件”', async () => {
    const user = userEvent.setup()
    const { calls } = installPreviewRoutes()
    renderWithApp(
      <FilePreviewProvider runId="W-1" mode="history">
        <Markdown content="请查看 `src/a.ts:12-13`。" />
      </FilePreviewProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'src/a.ts:12-13' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/历史回放不读取当前工作区文件/)).toBeInTheDocument()
    expect(within(dialog).getByText(/引用目标：/)).toBeInTheDocument()
    // 不请求预览接口
    expect(findCalls(calls, 'GET', '/api/v1/runs/W-1/files/preview')).toHaveLength(0)
    await user.click(within(dialog).getByRole('button', { name: '关闭文件预览' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('历史详情页接入：消息中的文件引用可点击，但只提示不读取当前工作区文件', async () => {
    const user = userEvent.setup()
    const node = makeNode({ nodeId: 'N-1', kind: 'requirements', title: '需求规格', attemptId: 'A-1', attemptNo: 1 })
    const snapshot = makeSnapshot({
      runId: 'W-17',
      title: '只读回放',
      status: 'cancelled',
      readOnly: true,
      lastSeq: 5,
      asOfSeq: 5,
      nodes: [node],
    })
    const detail: NodeDetailView = {
      runId: 'W-17',
      asOfSeq: 5,
      readOnly: true,
      node,
      attempts: [{ attemptId: 'A-1', attemptNo: 1, status: 'done', startedAt: '2026-12-21T06:12:00.000Z' }],
      attemptId: 'A-1',
      messages: [
        {
          messageId: 'M-1',
          sessionId: 'S-1',
          agentId: 'A-host',
          role: 'host',
          speakerName: '主持人',
          kind: 'speech',
          visibility: 'public',
          ordinal: 1,
          complete: true,
          content: '请查看 `src/a.ts:1` 的说明。',
          seq: 5,
          at: '2026-12-21T06:18:00.000Z',
          nodeId: 'N-1',
        },
      ],
      tools: [],
      interactions: [],
      approvals: [],
      artifacts: [],
      reviews: [],
    }
    const { calls } = installFetchMock([
      sessionRoute,
      { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
      { method: 'GET', path: '/api/v1/runs/W-17/history', handler: () => jsonResponse(snapshot) },
      {
        method: 'GET',
        path: '/api/v1/runs/W-17/history/timeline',
        handler: () =>
          jsonResponse({
            items: [
              {
                seq: 5,
                kind: 'message.completed',
                family: 'message',
                at: '2026-12-21T06:18:00.000Z',
                nodeId: 'N-1',
                summary: '主持人发言',
                payload: {},
              },
            ],
            nextAfterSeq: 5,
            hasMore: false,
            asOfSeq: 5,
          }),
      },
      { method: 'GET', path: '/api/v1/runs/W-17/nodes/N-1', handler: () => jsonResponse(detail) },
    ])
    renderWithApp(<HistoryDetailPage runId="W-17" />, { path: '/history/W-17' })

    const ref = await screen.findByRole('button', { name: 'src/a.ts:1' })
    await user.click(ref)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/历史回放不读取当前工作区文件/)).toBeInTheDocument()
    expect(findCalls(calls, 'GET', '/api/v1/runs/W-17/files/preview')).toHaveLength(0)
  })
})
