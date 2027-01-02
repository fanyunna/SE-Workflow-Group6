import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { openDatabase } from '../../src/server/db/connection';
import { DEMO_NAME, lockDemo } from '../../src/server/db/demo';
import { generateDemo } from '../../src/server/scripts/seed-demo';
import * as data from '../../src/server/scripts/demo-data';
import { adminLogin, readerLogin } from '../../src/server/services/auth';
import { borrowBook, renewLoanByReader, returnBook } from '../../src/server/services/loan';
import { countMyUnreadNotifications } from '../../src/server/services/notify';
import { createReservationByReader, pickupReservation } from '../../src/server/services/reservation';
import { payoffFine } from '../../src/server/services/fine';

it('重建只替换演示库，支持备份、运行互斥、校验失败和答辩流程', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'library-demo-'));
  const file = path.join(dir, DEMO_NAME);
  const normal = path.join(dir, 'library.db');
  fs.writeFileSync(normal, '原库');
  vi.stubEnv('LIB_FIXED_NOW', '2028-03-01');
  vi.stubEnv('DB_PATH', normal);
  try {
    const { credentials, counts } = generateDemo(dir);
    const lock = lockDemo(dir);
    try {
      expect(() => generateDemo(dir)).toThrow('演示库正在使用');
    } finally {
      lock.close();
    }
    const db = openDatabase(file);
    try {
      expect(adminLogin(db, { username: 'admin', password: credentials.admin }).subject.mustChangePassword).toBe(true);
      expect(readerLogin(db, { cardNo: 'S2026001', password: credentials.password }).subject.mustChangePassword).toBe(true);
      const borrow = (cardNo: string) => borrowBook(db, { cardNo, copyCode: 'B4001' });
      for (const [card, code] of [
        ['S2026002','E_FROZEN_OVERDUE'], ['S2026003','E_FROZEN_FINE'],
        ['S2026006','E_LOAN_LIMIT'], ['S2026007','E_FROZEN_DAMAGE'], ['S2026010','E_ACCOUNT_DISABLED'],
      ]) expect(() => borrow(card)).toThrowError(expect.objectContaining({ code }));
      const loan = borrow('S2026001');
      expect(renewLoanByReader(db, loan.readerId, loan.loanId).dueDate).not.toBe(loan.dueDate);
      expect(returnBook(db, { copyCode: 'B4001' }).fineId).toBeNull();
      expect(createReservationByReader(db, loan.readerId, { biblioId: 3 }).status).toBe('排队中');
      expect(returnBook(db, { copyCode: 'B0101' }).copyStatus).toBe('预约保留');
      expect(countMyUnreadNotifications(db, 4)).toBe(1);
      expect(pickupReservation(db, { cardNo: 'S2026004', copyCode: 'B0101' }).reservationStatus).toBe('已完成');
      expect(pickupReservation(db, { cardNo: 'S2026005', copyCode: 'B0201' }).reservationStatus).toBe('已完成');
      const late = returnBook(db, { copyCode: 'B0501' });
      expect(late.fineAmountFen).toBe(40);
      payoffFine(db, late.fineId, 1);
      expect(borrow('S2026002').copyCode).toBe('B4001');
    } finally {
      db.close();
    }
    const before = fs.readFileSync(file);
    vi.spyOn(data, 'validateDemo').mockImplementationOnce(() => { throw new Error('模拟校验失败'); });
    expect(() => generateDemo(dir)).toThrow('模拟校验失败');
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(generateDemo(dir).counts).toEqual(counts);
    expect(fs.readFileSync(path.join(dir, 'library-demo.previous.db')).equals(before)).toBe(true);
    expect(fs.readFileSync(normal, 'utf8')).toBe('原库');
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
