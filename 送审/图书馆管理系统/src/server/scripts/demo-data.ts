import assert from 'node:assert/strict';
import type { Database } from '../db/connection';
import { bootstrapDatabase, generateInitialPassword } from '../db/seed';
import { runExpirySweep } from '../db/cron';
import { getFixedNow, nowDate, setFixedNow } from '../domain/clock';
import { createReader, setReaderStatus } from '../services/auth';
import { createBiblio, addCopy, changeCopyStatusByAdmin } from '../services/catalog';
import { borrowBook, returnBook, renewLoanByAdmin } from '../services/loan';
import { createReservationByAdmin, pickupReservation, cancelReservationByAdmin } from '../services/reservation';
import { payoffFine, registerDamage, registerLost } from '../services/fine';
import { markAllMyNotificationsRead } from '../services/notify';
import { getCollectionReport, getLoanRankReport, getReaderActivityReport } from '../services/report';

// 顺序决定演示指南中的副本编号。前 20 种各 3 册，其余各 2 册。
const titles = [
  ['文学','三体','刘慈欣','重庆出版社'],
  ['文学','活着','余华','作家出版社'],
  ['文学','平凡的世界','路遥','北京十月文艺出版社'],
  ['科技','深入理解计算机系统','布赖恩特、奥哈拉伦','机械工业出版社'],
  ['文学','围城','钱锺书','人民文学出版社'],
  ['文学','呐喊','鲁迅','人民文学出版社'],
  ['文学','边城','沈从文','湖南文艺出版社'],
  ['文学','城南旧事','林海音','北京十月文艺出版社'],
  ['文学','红楼梦','曹雪芹、高鹗','人民文学出版社'],
  ['文学','西游记','吴承恩','人民文学出版社'],
  ['科技','算法导论','科尔曼等','机械工业出版社'],
  ['科技','代码整洁之道','罗伯特·马丁','人民邮电出版社'],
  ['科技','计算机网络','谢希仁','电子工业出版社'],
  ['科技','时间简史','史蒂芬·霍金','湖南科学技术出版社'],
  ['科技','从一到无穷大','乔治·伽莫夫','科学出版社'],
  ['科技','数学之美','吴军','人民邮电出版社'],
  ['历史','史记','司马迁','中华书局'],
  ['历史','万历十五年','黄仁宇','中华书局'],
  ['历史','中国历代政治得失','钱穆','生活·读书·新知三联书店'],
  ['历史','明朝那些事儿','当年明月','中国友谊出版公司'],
  ['历史','全球通史','斯塔夫里阿诺斯','北京大学出版社'],
  ['其他','乡土中国','费孝通','北京大学出版社'],
  ['艺术','艺术的故事','贡布里希','广西美术出版社'],
  ['艺术','美的历程','李泽厚','生活·读书·新知三联书店'],
  ['艺术','谈美','朱光潜','中华书局'],
  ['艺术','中国建筑史','梁思成','生活·读书·新知三联书店'],
  ['艺术','摄影笔记','宁思潇潇','人民邮电出版社'],
  ['教育','给教师的建议','苏霍姆林斯基','教育科学出版社'],
  ['教育','陶行知教育名篇','陶行知','教育科学出版社'],
  ['教育','民主主义与教育','杜威','人民教育出版社'],
  ['教育','学会提问','布朗、基利','机械工业出版社'],
  ['教育','如何阅读一本书','艾德勒、范多伦','商务印书馆'],
  ['教育','教育漫话','洛克','教育科学出版社'],
  ['文学','小王子','圣埃克苏佩里','人民文学出版社'],
  ['文学','瓦尔登湖','梭罗','上海译文出版社'],
  ['其他','茶之书','冈仓天心','生活·读书·新知三联书店'],
  ['其他','穷查理宝典','彼得·考夫曼','中信出版社'],
  ['其他','非暴力沟通','马歇尔·卢森堡','华夏出版社'],
  ['其他','思考，快与慢','丹尼尔·卡尼曼','中信出版社'],
  ['其他','苏菲的世界','乔斯坦·贾德','作家出版社'],
];

const names = '林知夏 周明远 陈雨桐 许星河 苏念安 赵亦凡 唐沐阳 叶清和 沈嘉宁 方子墨 顾云舟 江小满 陆书言 韩若溪 王景行 徐静宜 郑海宁 李秋白 秦韵 吴晨曦'.split(' ');

export function populateDemo(db: Database) {
  const original = getFixedNow();
  const base = nowDate();
  function daysAgo(days: number) {
    const date = new Date(base);
    date.setDate(date.getDate() - days);
    setFixedNow(date.toISOString());
  }
  try {
    daysAgo(365);
    const { initialPassword: admin } = bootstrapDatabase(db);
    assert(admin);
    const password = generateInitialPassword();
    const readers = names.map((name, i) => {
      const [prefix, offset, readerType] = i < 12 ? ['S', 0, '学生'] as const
        : i < 16 ? ['T', 12, '教师'] as const : ['R', 16, '其他读者'] as const;
      const cardNo = prefix + '2026' + String(i + 1 - offset).padStart(3, '0');
      return createReader(db, { name, cardNo, readerType, initialPassword: password });
    });
    const books = titles.map(([category, title, author, publisher], i) => {
      const { id: categoryId } = db.prepare('SELECT id FROM category WHERE name=?').get(category) as { id: number };
      const book = createBiblio(db, { title, author, publisher, categoryId });
      return Array.from({ length: i < 20 ? 3 : 2 }, (_, j) => addCopy(db, book.id, {
        copyCode: 'B' + String(i + 1).padStart(2, '0') + '0' + (j + 1),
        location: category + '区 ' + (i + 1) + ' 号架',
      }));
    });
    // 场景编号从 1 开始，与指南保持一致。
    const copy = (b: number, c = 1) => books[b - 1][c - 1];
    const borrow = (r: number, b: number, c = 1) =>
      borrowBook(db, { cardNo: readers[r - 1].cardNo, copyCode: copy(b, c).copyCode });
    const giveBack = (b: number, c = 1) => returnBook(db, { copyCode: copy(b, c).copyCode });
    const reserve = (r: number, b: number) =>
      createReservationByAdmin(db, { readerId: readers[r - 1].id, biblioId: copy(b).biblioId });
    const lendAll = (b: number) => books[b - 1].forEach((_, j) => borrow(14 + j, b, j + 1));

    // 历史借阅和六笔已核销罚款。
    for (let i = 0; i < 21; i++) {
      const b = [1, 2, 1, 4, 3, 11, 18, 24, 1, 31, 35][i % 11];
      daysAgo(350 - i * 6);
      borrow([1, 8, 9, 11, 12, 13, 17, 18][i % 8], b);
      daysAgo(346 - i * 6);
      giveBack(b);
    }
    const { id: adminId } = db.prepare('SELECT id FROM admin_account').get() as { id: number };
    for (let i = 0; i < 8; i++) {
      daysAgo(165 - i);
      borrow([1, 4, 5, 8, 9, 11, 3, 12][i], 5 + i);
    }
    for (let i = 0; i < 8; i++) {
      daysAgo(134 - 2 * i);
      const { fineId } = giveBack(5 + i);
      assert(fineId);
      if (i < 6) payoffFine(db, fineId, adminId);
    }

    // 每本只有两册，先借空，再还书触发到书通知。
    for (let i = 0; i < 8; i++) {
      const b = 21 + i;
      daysAgo(110 - i * 10);
      lendAll(b);
      const reservation = reserve(8, b);
      daysAgo(109 - i * 10);
      giveBack(b);
      giveBack(b, 2);
      if (i < 6) {
        pickupReservation(db, { reservationId: reservation.id });
        daysAgo(105 - i * 10);
        giveBack(b);
      } else {
        daysAgo(104 - i * 10);
        runExpirySweep(db);
      }
    }
    markAllMyNotificationsRead(db, readers[7].id);
    daysAgo(34);
    borrow(2, 5);
    daysAgo(14);
    borrow(13, 4);
    daysAgo(8);
    renewLoanByAdmin(db, { copyCode: copy(4).copyCode });
    borrow(1, 6);
    borrow(17, 7);
    for (let b = 8; b <= 17; b++) borrow(6, b);
    const damaged = borrow(7, 18);
    borrow(9, 19);
    daysAgo(4);
    giveBack(18);
    registerDamage(db, copy(18).id, { loanId: damaged.loanId, note: '封面破损' });
    registerLost(db, copy(19).id);
    changeCopyStatusByAdmin(db, copy(20).id, { status: '下架' });
    setReaderStatus(db, readers[9].id, { status: '停用' });

    daysAgo(2);
    for (const b of [1, 2, 3, 29, 30]) lendAll(b);
    for (const b of [1, 2, 3]) cancelReservationByAdmin(db, reserve(11, b).id);
    reserve(4, 1);
    daysAgo(1);
    reserve(9, 1);
    reserve(5, 2);
    reserve(11, 29);
    daysAgo(0);
    giveBack(2);
    giveBack(29);
    return { admin, password, cards: readers.map(r => r.cardNo) };
  } finally {
    setFixedNow(original);
  }
}

export function validateDemo(db: Database) {
  assert.equal(db.pragma('integrity_check', { simple: true }), 'ok');
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  const counts = { biblio: 40, copy: 100, reader: 20, loan: 80, reservation: 15, fine: 8, notification: 12 };
  for (const [table, count] of Object.entries(counts)) {
    assert.deepEqual(db.prepare('SELECT count(*) AS n FROM ' + table).get(), { n: count }, table);
  }
  assert.equal(db.prepare(`SELECT id FROM copy c WHERE
    (status='借出') != EXISTS(SELECT 1 FROM loan WHERE copy_id=c.id AND close_type='在借')
    OR (status='预约保留') != EXISTS(SELECT 1 FROM reservation WHERE locked_copy_id=c.id AND status='已到书待取')`).get(), undefined);
  assert.equal(db.prepare(`SELECT f.id FROM fine f JOIN loan l ON l.id=f.loan_id
    WHERE amount_fen != overdue_days*snap_unit_fen OR overdue_days != overdue_days_closed
    OR f.reader_id != l.reader_id`).get(), undefined);
  const queue = db.prepare(`SELECT card_no_display AS card FROM reservation r
    JOIN reader ON reader.id=r.reader_id JOIN biblio b ON b.id=r.biblio_id
    WHERE b.title='三体' AND r.status='排队中' ORDER BY r.created_at, r.id`).all();
  assert.deepEqual(queue, [{ card: 'S2026004' }, { card: 'S2026009' }]);
  assert.deepEqual(db.prepare('SELECT sum(is_read) AS n FROM notification').get(), { n: 10 });
  assert.equal(getCollectionReport(db).copyTotal, 100);
  assert(getLoanRankReport(db).books.length && getReaderActivityReport(db).items.length);
  return counts;
}
