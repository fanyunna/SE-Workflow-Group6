/**
 * 崩溃恢复夹具子进程：推进运行到命令启动（并写入 marker），写入 ready 文件后保持运行。
 * 父进程测试在 ready 后对子进程 SIGKILL，模拟「命令启动后、结果保存前杀死服务」。
 */
import { existsSync, writeFileSync } from 'node:fs'
import { answer, bindWorkspace, createRun, startTestApp } from '../integration/helpers.js'
import { driveToShellApproval, singleTaskShellSteps } from '../integration/flows.js'

async function main(): Promise<void> {
  const [dataDir, repo, readyFile] = process.argv.slice(2)
  if (!dataDir || !repo || !readyFile) throw new Error('usage: helper-crash.ts <dataDir> <repo> <readyFile>')
  const markerFile = `${repo}/crash-marker.txt`
  const steps = singleTaskShellSteps({
    command: "node -e \"require('fs').appendFileSync('crash-marker.txt','started\\n');setTimeout(()=>{},6000)\"",
    purpose: '崩溃恢复验证命令（写入标记后长睡眠）',
    afterWrite: { path: 'src/after.ts', content: 'export const after = 1\n' },
    reviewSubject: 'CS-1',
  })
  const { test, handle } = await startTestApp(steps, { dataDir })
  const ws = await bindWorkspace(test, repo, 'crashws')
  const runId = await createRun(test, ws, '做个崩溃恢复系统')
  const { approvalId } = await driveToShellApproval(test, runId, answer)
  await test.post(`/api/v1/approvals/${approvalId}/decisions`, { decision: 'once' })
  // 等待命令真正启动并写入标记
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    if (existsSync(markerFile)) break
    await new Promise((r) => setTimeout(r, 20))
  }
  if (!existsSync(markerFile)) throw new Error('命令未在预期时间内启动')
  // 留一点点时间让子进程进入 sleep（此时命令行已记录 running）
  await new Promise((r) => setTimeout(r, 150))
  writeFileSync(readyFile, JSON.stringify({ runId, approvalId }), 'utf8')
  // 保持运行直到被父进程杀死（不主动关闭，避免优雅收尾）
  setInterval(() => undefined, 1000)
  void handle
}

main().catch((err) => {
  console.error('[helper-crash] 失败：', err)
  process.exit(1)
})
