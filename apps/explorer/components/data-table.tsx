import Link from 'next/link';
import type { ReactNode } from 'react';

import { sortHref, type ExplorerQuery, type SortedTable } from '../lib/paging';
import { cx } from './board/cx';
import { Icon } from './board/icon';
import { SURFACE } from './board/styles';
import { AscendingIcon, DescendingIcon, SortIcon } from './icons';

export interface Column {
  label: string;
  right?: boolean;
  wide?: boolean;
  sort?: string;
  ascendingFirst?: boolean;
}

export interface EntryRow {
  key: string;
  href?: string;
  cells: readonly ReactNode[];
  item: {
    mark: ReactNode;
    title: ReactNode;
    detail: ReactNode;
    value: ReactNode;
    note?: ReactNode;
  };
}
export type TableRow = EntryRow | { key: string; day: string };

interface Sorting {
  query: ExplorerQuery;
  table: SortedTable;
}

const DAY =
  'bg-[color-mix(in_srgb,var(--bg)_45%,var(--panel))] text-xs text-dim';

const cellClass = (columns: readonly Column[], index: number) => {
  const column = columns[index]!;
  const rest = columns.slice(index + 1);
  return cx(
    'px-2 whitespace-nowrap first:pl-5 last:pr-5 lg:px-2.5 lg:first:pl-5 lg:last:pr-5',
    column.right && 'text-right',
    column.wide && 'max-lg:hidden',
    rest.length > 0 && rest.every((next) => next.wide) && 'max-lg:pr-5',
  );
};

function HeadLabel({ column, sorting }: { column: Column; sorting?: Sorting }) {
  if (!column.sort || !sorting) return column.label;
  const current = sorting.query.sorts[sorting.table];
  const active = current?.key === column.sort;
  const icon = !active
    ? SortIcon
    : current.desc
      ? DescendingIcon
      : AscendingIcon;
  return (
    <Link
      data-query-control=""
      href={sortHref(
        sorting.query,
        sorting.table,
        column.sort,
        column.ascendingFirst,
      )}
      scroll={false}
      className={cx(
        'group/sort inline-flex items-center gap-1 align-top transition-colors duration-150 hover:text-ink',
        column.right && 'flex-row-reverse',
        active && 'text-ink',
      )}
    >
      {column.label}
      <Icon
        icon={icon}
        className={cx(
          'size-3 shrink-0',
          !active && 'opacity-0 group-hover/sort:opacity-100',
        )}
      />
    </Link>
  );
}

const ariaSort = (column: Column, sorting?: Sorting) => {
  const current = sorting?.query.sorts[sorting.table];
  if (!column.sort || current?.key !== column.sort) return undefined;
  return current.desc ? 'descending' : 'ascending';
};

function WideTable({
  label,
  columns,
  rows,
  sorting,
}: {
  label: string;
  columns: readonly Column[];
  rows: readonly TableRow[];
  sorting?: Sorting;
}) {
  return (
    <table className="w-full border-collapse max-md:hidden">
      <caption className="sr-only">{label}</caption>
      <thead>
        <tr>
          {columns.map((column, index) => (
            <th
              key={column.label}
              scope="col"
              aria-sort={ariaSort(column, sorting)}
              className={cx(
                'h-[34px] text-left text-xs font-normal text-dim',
                cellClass(columns, index),
              )}
            >
              <HeadLabel column={column} sorting={sorting} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) =>
          'day' in row ? (
            <tr key={row.key} data-key={row.key}>
              <td
                colSpan={columns.length}
                className={cx('h-8 border-t border-line px-5', DAY)}
              >
                {row.day}
              </td>
            </tr>
          ) : (
            <tr
              key={row.key}
              data-key={row.key}
              data-href={row.href}
              className={cx(
                'transition-colors duration-120',
                row.href && 'cursor-pointer hover:bg-ink/4',
              )}
            >
              {row.cells.map((cell, index) => (
                <td
                  key={index}
                  className={cx(
                    'h-10 border-t border-line',
                    cellClass(columns, index),
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

const ITEM =
  'grid min-h-[54px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2.5 px-3.5 py-[9px]';

function ItemBody({ item }: { item: EntryRow['item'] }) {
  return (
    <>
      {item.mark}
      <span className="min-w-0">
        <span className="block truncate">{item.title}</span>
        <span className="block truncate text-xs text-dim">{item.detail}</span>
      </span>
      <span className="text-right">
        <span className="block">{item.value}</span>
        <span className="block text-xs text-dim">{item.note}</span>
      </span>
    </>
  );
}

function PhoneList({
  label,
  rows,
}: {
  label: string;
  rows: readonly TableRow[];
}) {
  return (
    <ul aria-label={label} className="divide-y divide-line md:hidden">
      {rows.map((row) =>
        'day' in row ? (
          <li
            key={row.key}
            data-key={row.key}
            className={cx('px-3.5 py-2', DAY)}
          >
            {row.day}
          </li>
        ) : (
          <li key={row.key} data-key={row.key}>
            {row.href ? (
              <Link
                href={row.href}
                className={cx(
                  ITEM,
                  'transition-colors duration-120 active:bg-ink/4',
                )}
              >
                <ItemBody item={row.item} />
              </Link>
            ) : (
              <div className={ITEM}>
                <ItemBody item={row.item} />
              </div>
            )}
          </li>
        ),
      )}
    </ul>
  );
}

export function DataTable(props: {
  label: string;
  columns: readonly Column[];
  rows: readonly TableRow[];
  sorting?: Sorting;
}) {
  return (
    <div
      data-surface=""
      className={cx(SURFACE.panel, 'overflow-x-auto overflow-y-hidden')}
    >
      <WideTable {...props} />
      <PhoneList label={props.label} rows={props.rows} />
    </div>
  );
}
