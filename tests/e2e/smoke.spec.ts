import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from '../../apps/server/src/app.js'
import { makeTempGitRepo, removeTempDir } from '@se-workflow/test-support'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn()
    } catch {
      // ignore
    }
  }
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/**
 * 真实 HTTP 冒烟（真实 TCP 端口，非 inject）：静态页/SPA 回退、会话 Cookie、CSRF、幂等写入、错误 envelope。
 * 前端组件级交互由 apps/web/tests 覆盖；本用例验证构建产物由服务端正常托管且跨进程边界可用。
 */
describe('E2E 冒烟：真实监听端口上的静态页与本机 API', () => {
  it('静态首页与 SPA 回退、会话与 CSRF 流程、绑定工作区、404 分流', async () => {
    const dataDir = tempDir('sew-e2e-data-')
    const webDist = tempDir('sew-e2e-web-')
    writeFileSync(join(webDist, 'index.html'), '<!doctype html><html><body><div id="root">se-workflow e2e</div></body></html>\n', 'utf8')
    const repo = await makeTempGitRepo({ files: { 'README.md': '# e2e\n' } })
    cleanups.push(async () => removeTempDir(repo))
    const handle = await createApp({ dataDir, webDist, silent: true, acquireLock: false, pollIntervalMs: 20 })
    cleanups.push(async () => handle.close())
    const { url } = await handle.listen(0, '127.0.0.1')
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    // 1) 静态首页与 SPA 回退
    const home = await fetch(`${url}/`)
    expect(home.status).toBe(200)
    expect(home.headers.get('content-type')).toContain('text/html')
    expect(await home.text()).toContain('se-workflow e2e')
    const spa = await fetch(`${url}/runs/W-1/history`)
    expect(spa.status).toBe(200)
    expect(await spa.text()).toContain('se-workflow e2e')

    // 2) 健康检查无需会话；业务接口无会话 401
    const health = await fetch(`${url}/api/v1/health`)
    expect(health.status).toBe(200)
    expect((await health.json()) as Record<string, unknown>).toMatchObject({ ok: true, service: 'se-workflow' })
    const unauth = await fetch(`${url}/api/v1/workspaces`)
    expect(unauth.status).toBe(401)
    const unauthBody = (await unauth.json()) as Record<string, unknown>
    expect(unauthBody).toMatchObject({ code: 'UNAUTHORIZED', retryable: false })
    expect(typeof unauthBody.requestId).toBe('string')

    // 3) 建立会话（Cookie + CSRF），并校验跨源写请求被拒
    const sessionRes = await fetch(`${url}/api/v1/session`)
    expect(sessionRes.status).toBe(200)
    const session = (await sessionRes.json()) as { csrfToken: string; sessionId: string }
    const setCookie = sessionRes.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('sew_session=')
    expect(setCookie).toContain('HttpOnly')
    const cookie = setCookie.split(';')[0]!
    const headers = {
      cookie,
      'x-csrf-token': session.csrfToken,
      'idempotency-key': 'e2e-bind-1',
      'content-type': 'application/json',
    }
    const crossOrigin = await fetch(`${url}/api/v1/workspaces`, {
      method: 'POST',
      headers: { ...headers, origin: 'http://evil.example.com' },
      body: JSON.stringify({ path: repo }),
    })
    expect(crossOrigin.status).toBe(403)
    expect(((await crossOrigin.json()) as Record<string, unknown>).code).toBe('ORIGIN_FORBIDDEN')

    // 4) 绑定工作区：同键同体重放返回同一结果，列表只有一个工作区
    const body = JSON.stringify({ path: repo, name: 'e2e-ws' })
    const created = await fetch(`${url}/api/v1/workspaces`, { method: 'POST', headers, body })
    expect(created.status).toBe(201)
    const createdJson = (await created.json()) as { requestId: string; workspace: { workspaceId: string; gitReady: boolean } }
    expect(createdJson.workspace.gitReady).toBe(true)
    const replay = await fetch(`${url}/api/v1/workspaces`, { method: 'POST', headers, body })
    expect(replay.status).toBe(201)
    expect(await replay.json()).toEqual(createdJson)
    const listRes = await fetch(`${url}/api/v1/workspaces`, { headers: { cookie } })
    expect(listRes.status).toBe(200)
    const list = (await listRes.json()) as { items: Array<{ workspaceId: string }> }
    expect(list.items.map((w) => w.workspaceId)).toEqual([createdJson.workspace.workspaceId])

    // 5) 未知 API 路由返回 JSON 404 envelope；非 API 路径回退到 SPA
    const api404 = await fetch(`${url}/api/v1/does-not-exist`, { headers: { cookie } })
    expect(api404.status).toBe(404)
    expect(((await api404.json()) as Record<string, unknown>).code).toBe('NOT_FOUND')
    const fallback = await fetch(`${url}/some/client/route`)
    expect(fallback.status).toBe(200)
    expect(await fallback.text()).toContain('se-workflow e2e')

    // 6) 全局响应安全头
    expect(home.headers.get('x-content-type-options')).toBe('nosniff')
    expect(home.headers.get('referrer-policy')).toBe('no-referrer')
    expect(typeof home.headers.get('x-request-id')).toBe('string')

    // 模拟服务启动后 Vite 重建，刷新深层路由应能加载新入口引用的资源。
    mkdirSync(join(webDist, 'assets'))
    writeFileSync(join(webDist, 'assets/index-new.css'), 'body{color:red}')
    writeFileSync(join(webDist, 'assets/index-new.js'), 'export default 1')
    writeFileSync(join(webDist, 'index.html'), '<link rel="stylesheet" href="/assets/index-new.css"><script type="module" src="/assets/index-new.js"></script>')
    const refreshed = await fetch(`${url}/runs/W-2`)
    expect(await refreshed.text()).toContain('index-new.js')
    const css = await fetch(`${url}/assets/index-new.css`)
    expect(css.status).toBe(200)
    expect(css.headers.get('content-type')).toMatch(/^text\/css\b/)
    expect(await css.text()).toBe('body{color:red}')
    const js = await fetch(`${url}/assets/index-new.js`)
    expect(js.status).toBe(200)
    expect(js.headers.get('content-type')).toMatch(/^(text|application)\/javascript\b/)
    expect(await js.text()).toBe('export default 1')
    const missing = await fetch(`${url}/assets/index-old.js?v=1`)
    expect(missing.status).toBe(404)
    expect(missing.headers.get('content-type')).not.toContain('text/html')
  })
})
