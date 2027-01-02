/**
 * 进程内每日定时任务（DES-63、DES-76；REQ-22、REQ-23、NFR-06、NFR-10、DEC-11）。
 *
 * 职责：
 * - `runExpirySweep(db, refDate?)`：到期失效清扫入口（供定时器与测试直接调用）。
 *   委托 `services/reservation.ts` 的 `sweepExpiredHolds(db, refDate)`：
 *   逐条把 `hold_deadline < refDate` 的「已到书待取」预约置「已失效 / 到期未取」，
 *   同事务写「预约失效」通知、释放锁定副本并按队列顺延（或回在馆）；
 *   每条独立事务，重复执行不重复通知与顺延（条件写幂等）。
 *   返回 `{ refDate, scanned, expired, skipped, failed, advanced, failures }`。
 * - `startExpiryScheduler(db, options?)`：启动定时器：
 *   1. 启动时立即补扫一次（保证进程停机期间已过期的预约在启动后立刻处置）；
 *   2. 之后每日本地时间 00:10 触发一次（递归 `setTimeout` 至下一个 00:10，触发后重算下次）；
 *   3. `timer.unref()` 不阻止进程退出；`stop()` 停表；重复启动不会重复建表（同一 db 上一次）。
 *
 * 约定：
 * - 不缓存时钟：调度时刻按 `domain/clock.ts` 的 `nowDate()` 计算（测试可注入 `LIB_FIXED_NOW`）；
 * - 运行日志只记扫描 / 成功 / 跳过 / 失败条数，不含明文口令、会话令牌与读者证件号（脱敏）；
 * - 单次清扫抛错不上抛到进程：捕获并记录日志，等待下一次触发。
 *
 * 装配方式（T-10 在服务启动处调用）：`startExpiryScheduler(ctx.db)`；进程退出前调用返回 handle 的 `stop()`。
 */

import type { Database } from './connection';
import { nowDate, today } from '../domain/clock';
import { sweepExpiredHolds, type HoldExpiryFailure } from '../services/reservation';

/** 每日定时触发时刻：本地时间 00:10（DES-63）。 */
export const EXPIRY_SWEEP_HOUR = 0;
export const EXPIRY_SWEEP_MINUTE = 10;

/** 到期失效清扫结果（扫描 / 成功 / 跳过 / 失败条数；`failed > 0` 时附失败明细）。 */
export interface ExpirySweepResult {
  /** 清扫采用的「当天日期」`YYYY-MM-DD` */
  refDate: string;
  /** 扫描到的过期「已到书待取」预约条数 */
  scanned: number;
  /** 本次成功置为「已失效」的条数 */
  expired: number;
  /** 条件写未命中而跳过的条数（已被并发处置） */
  skipped: number;
  /** 处理失败的条数（单条回滚，不影响其余） */
  failed: number;
  /** 本次触发队列顺延的次数（释放锁定副本并推进队首） */
  advanced: number;
  /** 失败明细（预约编号 + 错误消息，不含敏感信息） */
  failures: HoldExpiryFailure[];
}

/** 定时器句柄。 */
export interface ExpirySchedulerHandle {
  /** 立即执行一次清扫（返回本次结果）。 */
  runNow: (refDate?: string) => ExpirySweepResult;
  /** 停止定时器（幂等）。 */
  stop: () => void;
  /** 定时器是否在运行。 */
  readonly running: boolean;
  /** 下一次触发时刻（毫秒时间戳；未运行时为 null）。 */
  nextRunAt: () => number | null;
}

export interface ExpirySchedulerOptions {
  /** 启动时是否立即补扫（默认 true） */
  runOnStart?: boolean;
  /** 自定义日志函数（默认 `console.log`；测试可注入静默函数） */
  log?: (message: string) => void;
  /** 自定义错误日志函数（默认 `console.error`） */
  logError?: (message: string, error: unknown) => void;
}

function defaultLog(message: string): void {
  console.log(message);
}

function defaultLogError(message: string, error: unknown): void {
  console.error(message, error);
}

function formatLocalDate(date: Date): string {
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const pad = (n: number): string => (n < 10 ? `0${n}` : String(n));
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * 距下一个本地时间 00:10 的毫秒数（从 `from` 起算）。
 * 若当前时刻恰在 00:10:00.000 之前/等于，则取当天 00:10；已过则取次日 00:10。
 */
export function msUntilNextExpirySweep(from: Date = nowDate()): number {
  const next = new Date(from.getTime());
  next.setHours(EXPIRY_SWEEP_HOUR, EXPIRY_SWEEP_MINUTE, 0, 0);
  if (next.getTime() <= from.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next.getTime() - from.getTime();
}

/**
 * 到期失效清扫（供定时器与测试直接调用）：
 * 委托 `sweepExpiredHolds` 逐条条件写「已到书待取 → 已失效 / 到期未取」，
 * 同事务写「预约失效」通知、释放锁定副本并顺延；重复扫描不重复通知与顺延。
 * `refDate` 缺省取 `today()`；日志只记条数，不含读者标识。
 */
export function runExpirySweep(db: Database, refDate: string = today()): ExpirySweepResult {
  const result = sweepExpiredHolds(db, refDate);
  return {
    refDate: result.refDate,
    scanned: result.scanned,
    expired: result.expired,
    skipped: result.skipped,
    failed: result.failed,
    advanced: result.advanced,
    failures: result.failures,
  };
}

const activeSchedulers = new WeakMap<Database, ExpirySchedulerHandle>();

/**
 * 启动进程内每日到期失效定时任务：
 * - 启动时立即补扫一次（`runOnStart !== false`）；
 * - 之后每日本地时间 00:10 触发；触发后重算下一次；
 * - `timer.unref()`：不阻止进程退出；
 * - 同一 `db` 重复启动时先停掉旧的定时器（幂等），返回句柄可用 `stop()` 停止。
 */
export function startExpiryScheduler(db: Database, options: ExpirySchedulerOptions = {}): ExpirySchedulerHandle {
  const log = options.log ?? defaultLog;
  const logError = options.logError ?? defaultLogError;

  // 同一 db 已有定时器：先停掉，避免重复定时
  const existing = activeSchedulers.get(db);
  if (existing !== undefined) existing.stop();

  let timer: NodeJS.Timeout | null = null;
  let running = true;
  let nextRunAtMs: number | null = null;

  const sweep = (refDate?: string): ExpirySweepResult => {
    try {
      const result = runExpirySweep(db, refDate);
      log(
        `[到期失效定时任务] ${result.refDate}：扫描 ${result.scanned} 条，成功 ${result.expired} 条，跳过 ${result.skipped} 条，失败 ${result.failed} 条，顺延 ${result.advanced} 条`,
      );
      return result;
    } catch (error) {
      logError('[到期失效定时任务] 清扫执行异常（等待下次触发重试）', error);
      return {
        refDate: refDate ?? today(),
        scanned: 0,
        expired: 0,
        skipped: 0,
        failed: 0,
        advanced: 0,
        failures: [],
      };
    }
  };

  const scheduleNext = (): void => {
    if (!running) return;
    const delay = msUntilNextExpirySweep(nowDate());
    nextRunAtMs = Date.now() + delay;
    timer = setTimeout(() => {
      timer = null;
      sweep();
      scheduleNext();
    }, delay);
    if (typeof timer.unref === 'function') timer.unref();
  };

  if (options.runOnStart !== false) {
    // 启动补扫：进程停机期间已过保留截止日的预约立即处置
    sweep();
  }
  scheduleNext();

  const handle: ExpirySchedulerHandle = {
    runNow: (refDate?: string) => sweep(refDate),
    stop: () => {
      if (!running) return;
      running = false;
      nextRunAtMs = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      activeSchedulers.delete(db);
    },
    get running() {
      return running;
    },
    nextRunAt: () => nextRunAtMs,
  };
  activeSchedulers.set(db, handle);
  return handle;
}

/** 供测试使用：把 Date 格式化为本地日历日 `YYYY-MM-DD`（内部也用于日志）。 */
export { formatLocalDate };
