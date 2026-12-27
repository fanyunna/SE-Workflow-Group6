/**
 * 管理员口令本机命令行重置脚本（DES-84、REQ-02，落实 DEC-03 / DEC-05）。
 *
 * 用法（DES-84）：
 *   npm run reset-admin-password -- --password <新口令>
 *   npm run reset-admin-password            （在交互终端中隐藏回显输入新口令）
 *
 * 约束（REQ-02）：
 * 1. **字段白名单**：只更新 `admin_account` 的五个凭据字段 ——
 *      `password_hash`、`must_change_pwd = 1`、`failed_count = 0`、`locked_until = NULL`、
 *      `cred_version = cred_version + 1`；
 * 2. **不写 `session` 表**（既有会话靠「凭据版本 +1 + 每次请求回库比对」立即失效，REQ-02 规则⑤）；
 * 3. **不读写任何业务数据**（书目、副本、读者、借阅、预约、罚款、通知）；
 * 4. 不复用 Web 层服务（不导入 `services/*`、`guards/*`、`routes/*`），独立连接数据库文件；
 * 5. 口令规则同 REQ-01 规则④（长度 ≥ 8 且同时含字母与数字，且不得与当前口令相同）：
 *    不合规 → **不修改数据库**、打印违规项、退出码 **2**；
 * 6. 参数缺失 / 无法连接数据库 / 管理员账号不存在 → 打印原因并返回**非零**退出码（1）；
 * 7. 成功 → 打印提示（**不含**新口令明文）并退出码 0；重置后下次登录进入强制改密流程。
 *
 * 退出码：0 成功；2 新口令不合规；1 参数缺失 / 连接失败 / 其它错误。
 */

import fs from 'node:fs';
import readline from 'node:readline';
import { loadConfig } from '../config';
import { closeDatabase, openDatabase, withImmediateTransaction, type Database } from '../db/connection';
import { checkPasswordPolicy, hashPassword, verifyPassword } from '../db/seed';

/** 管理员用户名（DES-63 固定值，全库有且仅有 1 条管理员账号）。 */
const ADMIN_USERNAME = 'admin';

export const EXIT_OK = 0;
export const EXIT_ERROR = 1;
export const EXIT_PASSWORD_REJECTED = 2;

/** 输出通道（便于测试注入捕获，不影响命令行行为）。 */
export interface ResetScriptIO {
  out: (line: string) => void;
  err: (line: string) => void;
}

export const consoleIO: ResetScriptIO = {
  out: (line: string): void => {
    console.log(line);
  },
  err: (line: string): void => {
    console.error(line);
  },
};

function usageText(): string {
  return [
    '用法：npm run reset-admin-password -- --password <新口令>',
    '  或在交互终端直接运行 npm run reset-admin-password 后按提示输入新口令（不回显）。',
    '口令规则：长度不少于 8 位，且同时包含字母与数字，且不得与当前口令相同。',
  ].join('\n');
}

interface ParsedArgs {
  password: string | null;
  help: boolean;
  error: string | null;
}

/** 解析命令行参数：仅接受 `--password <值>` / `--password=<值>` / `--help`。 */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  let password: string | null = null;
  let help = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
      continue;
    }
    if (arg === '--password') {
      const next = argv[i + 1];
      if (next === undefined) return { password: null, help: false, error: '参数 --password 缺少取值。' };
      password = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('--password=')) {
      password = arg.slice('--password='.length);
      continue;
    }
    return { password: null, help: false, error: `无法识别的参数：${arg}` };
  }
  return { password, help, error: null };
}

/** 交互终端中读取口令（不回显）。非 TTY 返回 null（视为参数缺失）。 */
function promptHidden(question: string): Promise<string | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const writer = rl as unknown as { _writeToOutput: (text: string) => void };
    const original = writer._writeToOutput.bind(rl);
    writer._writeToOutput = (text: string): void => {
      // 回显关闭：只把换行交给终端，其余（含回显的输入）丢弃
      if (text.includes('\n') || text.includes('\r')) original(text);
    };
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

type ResetOutcome =
  | { exitCode: 0; message: string }
  | { exitCode: 2; message: string }
  | { exitCode: 1; message: string };

/**
 * 白名单 UPDATE（REQ-02 规则①）：只改 `admin_account` 的五个凭据字段，
 * 不动 `last_login_at`、不写 `session`、不触碰任何业务表。
 */
const WHITELIST_UPDATE_SQL =
  'UPDATE admin_account SET password_hash = ?, must_change_pwd = 1, failed_count = 0, locked_until = NULL, ' +
  'cred_version = cred_version + 1 WHERE username = ?';

function resetInDatabase(db: Database, newPassword: string): ResetOutcome {
  return withImmediateTransaction(db, (): ResetOutcome => {
    const admin = db
      .prepare('SELECT id, username, password_hash, cred_version FROM admin_account WHERE username = ?')
      .get(ADMIN_USERNAME) as { id: number; username: string; password_hash: string; cred_version: number } | undefined;
    if (admin === undefined) {
      return { exitCode: EXIT_ERROR, message: `管理员账号（${ADMIN_USERNAME}）不存在，无法重置口令。` };
    }
    if (verifyPassword(newPassword, admin.password_hash)) {
      return { exitCode: EXIT_PASSWORD_REJECTED, message: '新口令不符合口令规则，未修改数据库：不得与当前口令相同。' };
    }
    const info = db.prepare(WHITELIST_UPDATE_SQL).run(hashPassword(newPassword), admin.username);
    if (Number(info.changes) !== 1) {
      return { exitCode: EXIT_ERROR, message: '管理员口令重置失败：更新影响行数不为 1，已回滚。' };
    }
    return {
      exitCode: EXIT_OK,
      message:
        `管理员口令已重置（用户名：${admin.username}，凭据版本 ${admin.cred_version} → ${admin.cred_version + 1}）。` +
        '既有登录会话将在下一次请求时失效；下次登录须先修改初始口令。',
    };
  });
}

/**
 * 脚本主入口：`argv` 为去掉 `node <脚本>` 后的参数；`env` 用于定位数据库（`DB_PATH`，缺省 `data/library.db`）。
 * 返回进程退出码（0 成功 / 2 口令不合规 / 1 参数缺失或连接失败等）。
 */
export async function runResetAdminPassword(
  argv: readonly string[],
  io: ResetScriptIO = consoleIO,
  env: NodeJS.ProcessEnv = process.env,
): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.help) {
    io.out(usageText());
    return EXIT_OK;
  }
  if (parsed.error !== null) {
    io.err(`参数错误：${parsed.error}`);
    io.err(usageText());
    return EXIT_ERROR;
  }

  let newPassword = parsed.password;
  if (newPassword === null) {
    newPassword = await promptHidden('请输入新的管理员口令（不回显，回车确认）：');
    if (newPassword === null) {
      io.err('缺少参数：请使用 --password <新口令> 指定新口令，或在交互终端中直接运行后按提示输入。');
      io.err(usageText());
      return EXIT_ERROR;
    }
  }
  if (newPassword.length === 0) {
    io.err('缺少参数：新口令不能为空。');
    io.err(usageText());
    return EXIT_ERROR;
  }

  // 口令规则（REQ-01 规则④长度 / 字符类别部分）：不合规直接拒绝，不连接数据库、不修改任何数据
  const violations = checkPasswordPolicy(newPassword);
  if (violations.length > 0) {
    io.err(`新口令不符合口令规则，未修改数据库：${violations.join('；')}。`);
    io.err('口令规则：长度不少于 8 位，且同时包含字母与数字。');
    return EXIT_PASSWORD_REJECTED;
  }

  // 独立连接数据库（不经过 Web 应用与 service 层）
  let config;
  try {
    config = loadConfig(env);
  } catch (error) {
    io.err(`无法读取配置：${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  }
  if (!fs.existsSync(config.dbPath)) {
    io.err(`无法连接数据库：数据库文件不存在（${config.dbPath}）。请先启动一次服务以完成初始化。`);
    return EXIT_ERROR;
  }

  let db: Database;
  try {
    db = openDatabase(config.dbPath);
  } catch (error) {
    io.err(`无法连接数据库（${config.dbPath}）：${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  }

  try {
    const outcome = resetInDatabase(db, newPassword);
    if (outcome.exitCode === EXIT_OK) io.out(outcome.message);
    else io.err(outcome.message);
    return outcome.exitCode;
  } catch (error) {
    io.err(`重置失败：${error instanceof Error ? error.message : String(error)}`);
    return EXIT_ERROR;
  } finally {
    closeDatabase(db);
  }
}

if (require.main === module) {
  void runResetAdminPassword(process.argv.slice(2), consoleIO, process.env).then((code) => {
    process.exitCode = code;
  });
}
