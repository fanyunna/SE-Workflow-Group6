#!/usr/bin/env node
import { createApp, defaultDataDir } from './app.js'

async function main(): Promise<void> {
  const handle = await createApp()
  const { url } = await handle.listen()
  const webServed = handle.store ? true : true
  // 启动横幅：只打印定位信息，不打印密钥
  console.log(`[se-workflow] 本机服务已启动：${url}`)
  console.log(`[se-workflow] 数据目录：${defaultDataDir()}`)
  console.log(`[se-workflow] 诊断日志：${handle.dataDir}/logs`)
  console.log(`[se-workflow] 浏览器访问：${url}（若未构建前端请先运行 pnpm build:web；开发模式使用 pnpm dev）`)
  void webServed
  let closing = false
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return
    closing = true
    console.log(`[se-workflow] 收到 ${signal}，正在保存游标并关闭服务…`)
    try {
      await handle.close()
    } catch (err) {
      console.error('关闭失败：', err)
    }
    process.exit(0)
  }
  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

main().catch((err) => {
  console.error(`[se-workflow] 启动失败：${(err as Error).message}`)
  process.exit(1)
})
