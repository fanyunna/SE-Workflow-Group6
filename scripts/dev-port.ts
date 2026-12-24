/** 本机服务与 Vite 代理共用端口，禁止将环境变量直接拼入目标 URL。 */
export function devServerPort(): number {
  const port = Number(process.env.SE_WORKFLOW_PORT || 3088)
  if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 5173) {
    throw new Error('SE_WORKFLOW_PORT 须为 1 至 65535 的整数，且不能占用 Vite 的 5173 端口')
  }
  return port
}
