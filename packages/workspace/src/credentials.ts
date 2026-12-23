/**
 * 读取凭据：文件读取返回真实路径 + 摘要 + 运行 epoch；编辑/写入前用凭据校验，
 * 外部修改、符号链接变化、跨运行（epoch 变化）或换 agent/任务都会使旧凭据失效。
 */

export interface ReadCredential {
  agentId: string
  taskId?: string
  /** 读取时的工作区相对路径（POSIX `/`）。 */
  relativePath: string
  /** 读取时的真实绝对路径（符号链接已展开）。 */
  realPath: string
  /** 读取时整个文件的 sha256。 */
  hash: string
  /** 运行/租约 epoch；epoch 变化（重启、改派、新运行）使凭据失效。 */
  epoch: number
  issuedAt?: string
}

export interface MakeReadCredentialInput {
  agentId: string
  taskId?: string
  relativePath: string
  realPath: string
  hash: string
  epoch: number
  /** 时间注入（测试/确定性）。 */
  now?: () => Date
}

/** 创建读取凭据（纯构造；server 负责把凭据随工具结果返回或存会话）。 */
export function makeReadCredential(input: MakeReadCredentialInput): ReadCredential {
  if (typeof input.agentId !== 'string' || input.agentId === '') throw new Error('读取凭据缺少 agentId')
  if (typeof input.relativePath !== 'string' || input.relativePath === '') throw new Error('读取凭据缺少 relativePath')
  if (typeof input.realPath !== 'string' || input.realPath === '') throw new Error('读取凭据缺少 realPath')
  if (typeof input.hash !== 'string' || input.hash === '') throw new Error('读取凭据缺少 hash')
  if (!Number.isFinite(input.epoch)) throw new Error('读取凭据的 epoch 必须是数字')
  const credential: ReadCredential = {
    agentId: input.agentId,
    relativePath: input.relativePath,
    realPath: input.realPath,
    hash: input.hash,
    epoch: input.epoch,
  }
  if (input.taskId !== undefined) credential.taskId = input.taskId
  credential.issuedAt = (input.now ?? (() => new Date()))().toISOString()
  return credential
}

export type VerifyReadCredentialReason =
  | 'MISSING_CREDENTIAL'
  | 'HASH_MISMATCH'
  | 'EPOCH_MISMATCH'
  | 'REAL_PATH_MISMATCH'
  | 'RELATIVE_PATH_MISMATCH'
  | 'AGENT_MISMATCH'
  | 'TASK_MISMATCH'

export type VerifyReadCredentialErrorCode = 'READ_REQUIRED' | 'STALE_FILE'

export type VerifyReadCredentialResult =
  | { ok: true }
  | { ok: false; errorCode: VerifyReadCredentialErrorCode; reason: VerifyReadCredentialReason; message: string }

export interface VerifyReadCredentialInput {
  /** 编辑/写入携带的读取凭据；缺失（null/undefined）→ READ_REQUIRED。 */
  credential: ReadCredential | null | undefined
  /** 当前文件的 sha256。 */
  currentHash: string
  /** 当前解析出的真实绝对路径。 */
  currentRealPath: string
  /** 当前运行/租约 epoch。 */
  epoch: number
  /** 可选：当前请求的工作区相对路径；提供时一并校验。 */
  currentRelativePath?: string
  /** 可选：调用方身份；提供时校验凭据归属。 */
  agentId?: string
  /** 可选：当前任务 ID；提供时校验凭据归属。 */
  taskId?: string
}

/**
 * 校验读取凭据：
 * - 缺凭据 → READ_REQUIRED；
 * - hash 不符 → STALE_FILE；
 * - epoch 不符 → STALE_FILE；
 * - realPath 不符（例如符号链接被改指向）→ STALE_FILE；
 * - 可选：relativePath / agentId / taskId 不符 → STALE_FILE。
 */
export function verifyReadCredential(input: VerifyReadCredentialInput): VerifyReadCredentialResult {
  const cred = input.credential
  if (!cred) {
    return {
      ok: false,
      errorCode: 'READ_REQUIRED',
      reason: 'MISSING_CREDENTIAL',
      message: '编辑文件前必须先读取文件并获得读取凭据',
    }
  }
  if (cred.hash !== input.currentHash) {
    return {
      ok: false,
      errorCode: 'STALE_FILE',
      reason: 'HASH_MISMATCH',
      message: '文件内容已变化，读取凭据已失效；请重新读取文件后再编辑',
    }
  }
  if (cred.epoch !== input.epoch) {
    return {
      ok: false,
      errorCode: 'STALE_FILE',
      reason: 'EPOCH_MISMATCH',
      message: '运行或任务版本已变化，读取凭据已失效；请重新读取文件',
    }
  }
  if (cred.realPath !== input.currentRealPath) {
    return {
      ok: false,
      errorCode: 'STALE_FILE',
      reason: 'REAL_PATH_MISMATCH',
      message: '文件真实路径已变化（可能符号链接被修改），读取凭据已失效；请重新读取文件',
    }
  }
  if (input.currentRelativePath !== undefined && cred.relativePath !== input.currentRelativePath) {
    return {
      ok: false,
      errorCode: 'STALE_FILE',
      reason: 'RELATIVE_PATH_MISMATCH',
      message: '读取凭据对应的相对路径不匹配当前目标',
    }
  }
  if (input.agentId !== undefined && cred.agentId !== input.agentId) {
    return {
      ok: false,
      errorCode: 'STALE_FILE',
      reason: 'AGENT_MISMATCH',
      message: '读取凭据不属于当前 Agent，不能用于写入',
    }
  }
  if (input.taskId !== undefined && cred.taskId !== input.taskId) {
    return {
      ok: false,
      errorCode: 'STALE_FILE',
      reason: 'TASK_MISMATCH',
      message: '读取凭据不属于当前任务，不能用于写入',
    }
  }
  return { ok: true }
}
