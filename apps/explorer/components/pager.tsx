import { redirect } from 'next/navigation';

import {
  pageRedirect,
  sortedRows,
  tablePage,
  type ExplorerQuery,
  type PagedTable,
  type PagerView,
  type Sortable,
  type SortedTable,
} from '../lib/paging';
import { CONTROL_BUTTON } from './board/button';
import { cx } from './board/cx';
import Link from 'next/link';

export function pagedRows<T>(
  query: ExplorerQuery,
  table: PagedTable,
  rows: readonly T[],
  complete = true,
  by?: Record<string, (row: T) => Sortable>,
) {
  const sort =
    by && table in query.sorts ? query.sorts[table as SortedTable] : undefined;
  const page = tablePage(query, table, by ? sortedRows(rows, sort, by) : rows);
  const canonical = pageRedirect(query, table, page, complete);
  if (canonical) redirect(canonical);
  return page;
}

function Step({ href, label }: { href: string | undefined; label: string }) {
  return href ? (
    <Link href={href} scroll={false} className={CONTROL_BUTTON}>
      {label}
    </Link>
  ) : (
    <span
      aria-disabled
      className={cx(CONTROL_BUTTON, 'opacity-40 hover:border-edge')}
    >
      {label}
    </span>
  );
}

export function Pager({ label, view }: { label: string; view: PagerView }) {
  if (view.pages <= 1) return null;
  return (
    <nav
      aria-label={`${label} pages`}
      data-query-control=""
      className="mt-4 flex items-center gap-1.5 text-dim"
    >
      <span className="mr-auto">{view.rows}</span>
      <Step
        href={view.hrefs[view.page - 1]}
        label={view.previousLabel ?? 'Previous'}
      />
      <Step href={view.hrefs[view.page + 1]} label={view.nextLabel ?? 'Next'} />
    </nav>
  );
}
