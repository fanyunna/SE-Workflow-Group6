// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { describe, expect, it } from 'vitest'
import { act, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AppShell } from '../src/app/shell.js'
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, useAppStore } from '../src/transport/store.js'
import { installFetchMock, jsonResponse, renderWithApp, sessionRoute } from './helpers.js'

function renderShell() {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  installFetchMock([
    sessionRoute,
    { method: 'GET', path: '/api/v1/runs/active', handler: () => jsonResponse({ active: null }) },
    { method: 'GET', path: '/api/v1/workspaces', handler: () => jsonResponse({ items: [] }) },
  ])
  return renderWithApp(<AppShell>工作台</AppShell>, { path: '/' })
}

describe('侧栏宽度拖动调节', () => {
  it('桌面下渲染分隔柄，方向键微调、Home/End 到边界、Enter 复位且记忆到 localStorage', async () => {
    const user = userEvent.setup()
    const { container } = renderShell()
    const handle = screen.getByRole('separator', { name: '拖动调节侧栏宽度' })
    expect(handle).toHaveAttribute('aria-orientation', 'vertical')
    expect(handle).toHaveAttribute('tabindex', '0')

    handle.focus()
    await user.keyboard('{ArrowRight}')
    expect(useAppStore.getState().sidebarWidth).toBe(234)
    expect(container.querySelector('.app')?.getAttribute('style')).toContain('234px')
    expect(window.localStorage.getItem('sew.sidebarWidth')).toBe('234')

    await user.keyboard('{ArrowLeft}{Shift>}{ArrowLeft}{/Shift}')
    expect(useAppStore.getState().sidebarWidth).toBe(186)

    await user.keyboard('{Home}')
    expect(useAppStore.getState().sidebarWidth).toBe(SIDEBAR_MIN_WIDTH)
    await user.keyboard('{End}')
    expect(useAppStore.getState().sidebarWidth).toBe(SIDEBAR_MAX_WIDTH)

    await user.keyboard('{Enter}')
    expect(useAppStore.getState().sidebarWidth).toBeNull()
    expect(window.localStorage.getItem('sew.sidebarWidth')).toBeNull()
    expect(container.querySelector('.app')?.getAttribute('style') ?? '').not.toContain('px')
  })

  it('双击分隔柄恢复默认；收起侧栏后不再渲染分隔柄', async () => {
    const user = userEvent.setup()
    renderShell()
    useAppStore.getState().setSidebarWidth(300)
    const handle = screen.getByRole('separator', { name: '拖动调节侧栏宽度' })
    await user.dblClick(handle)
    expect(useAppStore.getState().sidebarWidth).toBeNull()

    act(() => {
      useAppStore.getState().setSidebarWidth(280)
      useAppStore.getState().setSidebarCollapsed(true)
    })
    expect(screen.queryByRole('separator', { name: '拖动调节侧栏宽度' })).not.toBeInTheDocument()
  })

  it('setSidebarWidth 将宽度限制在合法范围', () => {
    useAppStore.getState().setSidebarWidth(50)
    expect(useAppStore.getState().sidebarWidth).toBe(SIDEBAR_MIN_WIDTH)
    useAppStore.getState().setSidebarWidth(9999)
    expect(useAppStore.getState().sidebarWidth).toBe(SIDEBAR_MAX_WIDTH)
    fireEvent.keyDown(document, { key: 'Escape' })
  })
})
