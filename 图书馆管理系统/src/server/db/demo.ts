import fs from 'node:fs';
import path from 'node:path';
import { openDatabase } from './connection';

export const DEMO_NAME = 'library-demo.db';

// 独立文件上的写事务在进程退出时自动释放，也能覆盖替换数据库文件的瞬间。
export function lockDemo(directory: string) {
  fs.mkdirSync(directory, { recursive: true });
  const lock = openDatabase(path.join(directory, 'library-demo.lock.db'), { wal: false, busyTimeoutMs: 0 });
  try {
    lock.exec('BEGIN IMMEDIATE');
    return lock;
  } catch (error) {
    lock.close();
    if ((error as {code?: string}).code === 'SQLITE_BUSY') {
      throw new Error('演示库正在使用，请先停止演示服务或等待生成完成。');
    }
    throw error;
  }
}
