import { describe, expect, it } from 'vitest';
import {
  addDays,
  compareDates,
  diffDays,
  fromEpochDay,
  isAfter,
  isDateString,
  isOnOrBefore,
  overdueDays,
  parseDateParts,
  toEpochDay,
} from '../../src/server/domain/date';

describe('日期算术（DES-64、DES-97）', () => {
  it('验收日期用例：addDays 按自然日推进', () => {
    expect(addDays('2026-01-01', 30)).toBe('2026-01-31');
    expect(addDays('2026-02-20', 15)).toBe('2026-03-07');
    expect(addDays('2026-01-31', 30)).toBe('2026-03-02');
    expect(addDays('2026-03-10', 3)).toBe('2026-03-13');
    expect(addDays('2026-12-20', 15)).toBe('2027-01-04');
  });

  it('跨月、跨年与闰年边界', () => {
    expect(addDays('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDays('2024-02-29', 1)).toBe('2024-03-01');
    expect(addDays('2025-02-28', 1)).toBe('2025-03-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-01-01', 0)).toBe('2026-01-01');
    expect(addDays('2026-01-01', 365)).toBe('2027-01-01');
    expect(addDays('2024-01-01', 366)).toBe('2025-01-01');
  });

  it('应还日 / 续借日 / 保留截止日业务公式', () => {
    // 学生默认借期 30 天：01-01 借出 → 01-31 应还
    expect(addDays('2026-01-01', 30)).toBe('2026-01-31');
    // 续借在当前应还日上加续借天数（不是借出日）
    expect(addDays('2026-01-31', 30)).toBe('2026-03-02');
    // 保留截止日 = 到书日 + 保留天数
    expect(addDays('2026-03-10', 3)).toBe('2026-03-13');
  });

  it('overdueDays(due, ref) = max(0, ref − due)：应还日当天为 0，次日起算 1', () => {
    expect(overdueDays('2026-01-31', '2026-01-31')).toBe(0);
    expect(overdueDays('2026-01-31', '2026-02-01')).toBe(1);
    expect(overdueDays('2026-01-31', '2026-03-02')).toBe(30);
    expect(overdueDays('2026-02-10', '2026-02-01')).toBe(0);
    expect(overdueDays('2026-02-28', '2026-03-01')).toBe(1);
    expect(overdueDays('2027-01-01', '2026-12-31')).toBe(0);
  });

  it('diffDays 有向差与 compareDates 三值比较', () => {
    expect(diffDays('2026-02-01', '2026-01-31')).toBe(1);
    expect(diffDays('2026-03-02', '2026-01-31')).toBe(30);
    expect(diffDays('2026-01-31', '2026-02-01')).toBe(-1);
    expect(diffDays('2026-05-05', '2026-05-05')).toBe(0);

    expect(compareDates('2026-01-31', '2026-02-01')).toBe(-1);
    expect(compareDates('2026-02-01', '2026-01-31')).toBe(1);
    expect(compareDates('2026-02-01', '2026-02-01')).toBe(0);
  });

  it('isOnOrBefore / isAfter 的等号边界', () => {
    expect(isOnOrBefore('2026-03-13', '2026-03-13')).toBe(true);
    expect(isOnOrBefore('2026-03-14', '2026-03-13')).toBe(false);
    expect(isOnOrBefore('2026-03-12', '2026-03-13')).toBe(true);
    expect(isAfter('2026-03-14', '2026-03-13')).toBe(true);
    expect(isAfter('2026-03-13', '2026-03-13')).toBe(false);
    expect(isAfter('2026-03-12', '2026-03-13')).toBe(false);
  });

  it('日期字符串合法性校验与解析', () => {
    expect(isDateString('2026-01-31')).toBe(true);
    expect(isDateString('2024-02-29')).toBe(true);
    expect(isDateString('2025-02-29')).toBe(false);
    expect(isDateString('2026-13-01')).toBe(false);
    expect(isDateString('2026-1-1')).toBe(false);
    expect(isDateString('2026-01-31T00:00:00Z')).toBe(false);
    expect(isDateString(20260131)).toBe(false);
    expect(parseDateParts('2026-03-10')).toEqual({ year: 2026, month: 3, day: 10 });
    expect(() => parseDateParts('2026-02-30')).toThrow(RangeError);
    expect(() => parseDateParts('2026/03/10')).toThrow(RangeError);
  });

  it('自然日序号往返', () => {
    expect(fromEpochDay(toEpochDay('2026-03-10'))).toBe('2026-03-10');
    expect(toEpochDay('2026-03-11') - toEpochDay('2026-03-10')).toBe(1);
    expect(() => fromEpochDay(Number.NaN)).toThrow(RangeError);
  });
});
