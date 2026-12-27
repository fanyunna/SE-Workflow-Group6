/**
 * A-9 统计报表（管理员端）。
 *
 * 依据：DES-20 A-9、DES-47 报表、REQ-33、REQ-12、NFR-12、NFR-18。
 * 范围：三张表——借阅量排行（书目 / 分类）、馆藏概况与分类分布、读者活跃度 Top 10（脱敏证件号）。
 * 明确不做：时间区间选择、导出控件、仪表盘。
 * 页面只展示服务端返回值，不做任何统计计算或业务判定；失败文案原样取服务端 `message`。
 */
import { useEffect, useState, type ReactElement } from 'react';
import { api } from '../../api/client';
import { ActionButton, EmptyState, NoticeBar, useNotice } from '../../components';
import type { PageProps } from '../../router';
import { StatCard } from './adminFields';
import { asRecord, numberOf, recordsOf, textOf } from './adminShared';

/** 从多种可能的返回形状里取列表：数组 / { items } / { [key]: [...] }。 */
function pickRows(data: unknown, keys: string[]): Record<string, unknown>[] {
  if (Array.isArray(data)) return recordsOf(data);
  const record = asRecord(data);
  for (const key of keys) {
    const list = recordsOf(record[key]);
    if (list.length > 0) return list;
  }
  return [];
}

interface SectionState<T> {
  data: T | null;
  error: boolean;
}

export default function A9Reports({}: PageProps): ReactElement {
  const { notice, showError, clear } = useNotice();

  const [reloadTick, setReloadTick] = useState(0);
  const [loading, setLoading] = useState(false);

  const [loanRank, setLoanRank] = useState<SectionState<unknown>>({ data: null, error: false });
  const [collection, setCollection] = useState<SectionState<unknown>>({ data: null, error: false });
  const [readerActivity, setReaderActivity] = useState<SectionState<unknown>>({
    data: null,
    error: false,
  });

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void Promise.allSettled([
      api.admin.reports.loanRank().then((data) => {
        if (!controller.signal.aborted) setLoanRank({ data, error: false });
      }),
      api.admin.reports.collection().then((data) => {
        if (!controller.signal.aborted) setCollection({ data, error: false });
      }),
      api.admin.reports.readerActivity().then((data) => {
        if (!controller.signal.aborted) setReaderActivity({ data, error: false });
      }),
    ]).then((results) => {
      if (controller.signal.aborted) return;
      for (const entry of results) {
        if (entry.status === 'rejected') showError(entry.reason);
      }
      if (results[0].status === 'rejected') setLoanRank({ data: null, error: true });
      if (results[1].status === 'rejected') setCollection({ data: null, error: true });
      if (results[2].status === 'rejected') setReaderActivity({ data: null, error: true });
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [reloadTick, showError]);

  const handleReload = (): void => {
    setReloadTick((tick) => tick + 1);
  };

  // ---- 借阅量排行 ----
  const loanRankData = asRecord(loanRank.data);
  const bookRankRows = pickRows(loanRank.data, ['books', 'bookRanking', 'biblioRanking', 'items', 'list']);
  const categoryRankRows = pickRows(loanRankData.categories ?? loanRankData.categoryRanking, [
    'categories',
    'items',
    'list',
  ]);

  // ---- 馆藏概况与分类分布 ----
  const collectionData = asRecord(collection.data);
  const statusDistribution = pickRows(collectionData.statusDistribution ?? collectionData.statusStats, [
    'items',
    'list',
  ]);
  const categoryDistribution = pickRows(
    collectionData.categoryDistribution ?? collectionData.categories,
    ['items', 'list'],
  );

  // ---- 读者活跃度 Top 10 ----
  const activityRows = pickRows(readerActivity.data, ['items', 'readers', 'list', 'ranking', 'top']);

  return (
    <div className="page page--wide" aria-label="统计报表">
      <h1 className="page-title">统计报表</h1>

      <NoticeBar notice={notice} onClose={clear} />

      <div className="form-actions">
        <ActionButton type="button" className="btn-ghost" busy={loading} onClick={handleReload}>
          刷新
        </ActionButton>
      </div>

      {/* ---------------------------------------------------------------- 表一：借阅量排行 */}
      <section className="page-section" aria-label="借阅量排行">
        <h2 className="page-subtitle">借阅量排行</h2>

        {loanRank.error ? (
          <EmptyState text="借阅量排行加载失败" hint="请查看上方服务端提示后刷新重试。" />
        ) : (
          <>
            <h3 className="section-subtitle">书目借阅量排行</h3>
            {bookRankRows.length === 0 ? (
              <EmptyState text="暂无书目排行数据" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="num">名次</th>
                      <th>书名</th>
                      <th className="num">馆藏总副本数</th>
                      <th className="num">借阅量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bookRankRows.map((row, index) => (
                      <tr key={`book-rank-${index}`}>
                        <td className="num">{textOf(row, ['rank'])}</td>
                        <td>{textOf(row, ['title', 'bookTitle', 'biblioTitle'])}</td>
                        <td className="num">{textOf(row, ['totalCopyCount', 'copyCount'])}</td>
                        <td className="num">{textOf(row, ['loanCount', 'count'])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <h3 className="section-subtitle">分类借阅量排行</h3>
            {categoryRankRows.length === 0 ? (
              <EmptyState text="暂无分类排行数据" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th className="num">名次</th>
                      <th>分类</th>
                      <th className="num">借阅量</th>
                    </tr>
                  </thead>
                  <tbody>
                    {categoryRankRows.map((row, index) => (
                      <tr key={`category-rank-${index}`}>
                        <td className="num">{textOf(row, ['rank'])}</td>
                        <td>{textOf(row, ['categoryName', 'name', 'category'])}</td>
                        <td className="num">{textOf(row, ['loanCount', 'count'])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {/* ---------------------------------------------------------------- 表二：馆藏概况与分类分布 */}
      <section className="page-section" aria-label="馆藏概况与分类分布">
        <h2 className="page-subtitle">馆藏概况与分类分布</h2>

        {collection.error ? (
          <EmptyState text="馆藏概况加载失败" hint="请查看上方服务端提示后刷新重试。" />
        ) : (
          <>
            <div className="stats">
              <StatCard
                label="馆藏书目总数"
                value={textOf(collectionData, ['biblioTotal', 'bookTotal', 'totalBiblio'])}
              />
              <StatCard
                label="馆藏副本总数"
                value={textOf(collectionData, ['copyTotal', 'totalCopy', 'totalCopies'])}
              />
              {numberOf(collectionData, ['inLibraryCopyCount', 'inLibraryTotal']) !== null ? (
                <StatCard
                  label="在馆副本数"
                  value={textOf(collectionData, ['inLibraryCopyCount', 'inLibraryTotal'])}
                />
              ) : null}
              {numberOf(collectionData, ['availableCopyCount', 'availableTotal']) !== null ? (
                <StatCard
                  label="可借副本数"
                  value={textOf(collectionData, ['availableCopyCount', 'availableTotal'])}
                />
              ) : null}
            </div>

            <h3 className="section-subtitle">副本状态分布</h3>
            {statusDistribution.length === 0 ? (
              <EmptyState text="暂无状态分布数据" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>副本状态</th>
                      <th className="num">数量</th>
                      <th className="num">占比</th>
                    </tr>
                  </thead>
                  <tbody>
                    {statusDistribution.map((row, index) => (
                      <tr key={`status-dist-${index}`}>
                        <td>{textOf(row, ['status', 'name'])}</td>
                        <td className="num">{textOf(row, ['count', 'copyCount', 'total'])}</td>
                        <td className="num">{textOf(row, ['ratio', 'percent', 'percentage'])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <h3 className="section-subtitle">分类分布</h3>
            {categoryDistribution.length === 0 ? (
              <EmptyState text="暂无分类分布数据" />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>分类</th>
                      <th className="num">书目数</th>
                      <th className="num">副本数</th>
                    </tr>
                  </thead>
                  <tbody>
                    {categoryDistribution.map((row, index) => (
                      <tr key={`category-dist-${index}`}>
                        <td>{textOf(row, ['categoryName', 'name', 'category'])}</td>
                        <td className="num">{textOf(row, ['biblioCount', 'bookCount'])}</td>
                        <td className="num">{textOf(row, ['copyCount', 'count'])}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </section>

      {/* ---------------------------------------------------------------- 表三：读者活跃度 Top 10 */}
      <section className="page-section" aria-label="读者活跃度 Top 10">
        <h2 className="page-subtitle">读者活跃度 Top 10</h2>

        {readerActivity.error ? (
          <EmptyState text="读者活跃度加载失败" hint="请查看上方服务端提示后刷新重试。" />
        ) : activityRows.length === 0 ? (
          <EmptyState text="暂无读者活跃度数据" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th className="num">名次</th>
                  <th>读者姓名</th>
                  <th>读者类型</th>
                  <th>证件号（脱敏）</th>
                  <th className="num">累计借阅量</th>
                  <th className="num">当前在借数</th>
                </tr>
              </thead>
              <tbody>
                {activityRows.map((row, index) => (
                  <tr key={`reader-activity-${index}`}>
                    <td className="num">{textOf(row, ['rank'])}</td>
                    <td>{textOf(row, ['name', 'readerName'])}</td>
                    <td>{textOf(row, ['readerType', 'type'])}</td>
                    <td>{textOf(row, ['cardNoMasked', 'cardNoDisplay', 'cardNo'])}</td>
                    <td className="num">{textOf(row, ['loanCount', 'count', 'totalLoanCount'])}</td>
                    <td className="num">
                      {textOf(row, ['currentLoanCount', 'activeLoanCount', 'borrowingCount'])}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
