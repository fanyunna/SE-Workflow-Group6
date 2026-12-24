import * as fs from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import git from 'isomorphic-git'

/**
 * 临时目录 / 临时 Git 仓库夹具。
 *
 * 约定：只使用系统临时目录（os.tmpdir()）或调用方传入的目录，不访问真实用户目录；
 * 每个夹具由调用方在测试结束时用 removeTempDir 清理（或在 afterAll 中统一清理）。
 */

/** 在 os.tmpdir() 下创建唯一临时目录，返回绝对路径。 */
export async function makeTempDir(prefix = 'se-workflow-test-'): Promise<string> {
  return await mkdtemp(join(tmpdir(), prefix))
}

/** 递归删除临时目录（容错：不存在时忽略）。 */
export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true })
}

export interface MakeTempGitRepoOptions {
  /**
   * 是否创建初始提交；**默认 true**。
   * 传 false 得到“有效 Git 根但无任何提交”的仓库（对应 A01 无提交仓库场景）。
   */
  commit?: boolean
  /** 相对仓库根的文件路径 → UTF-8 文本内容；父目录自动创建。 */
  files?: Record<string, string>
  /** 复用已创建的目录；缺省用 makeTempDir 新建。 */
  dir?: string
  /** 初始分支名；默认 'main'。 */
  defaultBranch?: string
  /** 提交作者/提交者；默认 'SE-Workflow Test <test@example.invalid>'。 */
  author?: { name: string; email: string }
  /** 初始提交信息；默认 'initial commit'。 */
  message?: string
}

/**
 * 在临时目录初始化 Git 仓库并写入文件，返回仓库根目录绝对路径。
 * 使用 isomorphic-git（纯 JS，不依赖系统 git 配置或用户目录）。
 * 默认创建初始提交；`{ commit: false }` 时只 `git init` 并写入文件，不产生提交。
 */
export async function makeTempGitRepo(options: MakeTempGitRepoOptions = {}): Promise<string> {
  const dir = options.dir ?? (await makeTempDir('se-workflow-repo-'))
  await mkdir(dir, { recursive: true })
  await git.init({ fs, dir, defaultBranch: options.defaultBranch ?? 'main' })

  const files = options.files ?? {}
  const relativePaths = Object.keys(files).sort()
  for (const relative of relativePaths) {
    if (relative.startsWith('/') || relative.split(/[\\/]/).includes('..')) {
      throw new Error(`makeTempGitRepo：文件路径必须是仓库内相对路径：${relative}`)
    }
    const fullPath = join(dir, relative)
    await mkdir(dirname(fullPath), { recursive: true })
    await writeFile(fullPath, files[relative], 'utf8')
  }

  if (options.commit ?? true) {
    for (const relative of relativePaths) {
      await git.add({ fs, dir, filepath: relative })
    }
    const author = options.author ?? { name: 'SE-Workflow Test', email: 'test@example.invalid' }
    await git.commit({
      fs,
      dir,
      message: options.message ?? 'initial commit',
      author,
      committer: author,
    })
  }
  return dir
}
