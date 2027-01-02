import fs from 'node:fs';
import path from 'node:path';
import { findProjectRoot } from '../config';
import { openDatabase } from '../db/connection';
import { DEMO_NAME, lockDemo } from '../db/demo';
import { populateDemo, validateDemo } from './demo-data';

export function generateDemo(directory: string) {
  const target = path.join(directory, DEMO_NAME);
  const lock = lockDemo(directory);
  try {
    const staging = fs.mkdtempSync(path.join(directory, '.demo-'));
    try {
      const file = path.join(staging, DEMO_NAME);
      const db = openDatabase(file);
      let result;
      try {
        const credentials = populateDemo(db);
        result = { credentials, counts: validateDemo(db) };
      } finally {
        db.close();
      }
      if (fs.existsSync(target)) {
        if (!fs.lstatSync(target).isFile()) throw new Error('演示库路径必须是普通文件');
        // 异常退出可能留下 WAL，先由 SQLite 恢复并合并，不能只复制主文件。
        const old = openDatabase(target, { busyTimeoutMs: 0 });
        try {
          old.pragma('wal_checkpoint(TRUNCATE)');
        } finally {
          old.close();
        }
      }
      for (const p of [target, file]) {
        if (['-wal', '-shm', '-journal'].some(s => fs.existsSync(p + s))) {
          throw new Error('数据库仍有关联文件，请先关闭所有访问演示库的程序。');
        }
      }
      if (fs.existsSync(target)) {
        const backup = path.join(staging, 'previous.db');
        fs.copyFileSync(target, backup);
        fs.renameSync(backup, path.join(directory, 'library-demo.previous.db'));
      }
      fs.renameSync(file, target);
      return result;
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  } finally {
    lock.close();
  }
}

if (require.main === module) {
  delete process.env.LIB_FIXED_NOW;
  const directory = path.join(findProjectRoot(), 'data');
  const { credentials, counts } = generateDemo(directory);
  console.log('演示库已生成', path.join(directory, DEMO_NAME), counts);
  console.log('以下初始口令仅本次显示，首次登录须修改。');
  console.log('管理员 admin', credentials.admin);
  console.log('读者', credentials.cards.join(' '));
  console.log('读者初始口令', credentials.password);
}
