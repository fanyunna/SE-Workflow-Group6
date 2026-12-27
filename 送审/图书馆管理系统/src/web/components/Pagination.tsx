/**
 * 分页器（NFR-13、C-8）：展示总数与页码，切换页码回调由页面发起新的列表请求。
 */
import type { ReactElement } from 'react';
import type { Pagination as PaginationMeta } from '../api/client';

export interface PaginationProps {
  /** 服务端返回的分页元信息 `{ total, page, pageSize }`。 */
  pagination?: PaginationMeta | null;
  onPageChange: (page: number) => void;
  /** 计数单位（默认「条」）。 */
  unit?: string;
}

export function Pagination({ pagination, onPageChange, unit = '条' }: PaginationProps): ReactElement | null {
  if (!pagination) return null;
  const { total, page } = pagination;
  const pageSize = pagination.pageSize > 0 ? pagination.pageSize : 20;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="pagination">
      <span className="pagination-info">
        共 {total} {unit} · 第 {page} / {totalPages} 页
      </span>
      <span className="pagination-actions">
        <button type="button" className="btn btn-small" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          上一页
        </button>
        <button
          type="button"
          className="btn btn-small"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          下一页
        </button>
      </span>
    </div>
  );
}
