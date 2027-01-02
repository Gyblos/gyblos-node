import {
  ArrowDown01Icon,
  ArrowLeft01Icon,
  ArrowRight01Icon,
  ArrowUp01Icon,
  Search01Icon,
  UnfoldMoreIcon,
} from '@hugeicons/core-free-icons';
import { cn } from 'cn';
import { useState, type ReactNode } from 'react';

import { Icon, IconAction } from './common';
import { Button } from './components/ui/button';
import { CardDescription, CardHeader, CardTitle } from './components/ui/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './components/ui/empty';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from './components/ui/input-group';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table';
import { TABLE_SIZES, UI } from './constants';
import { tablePage, type SortValue, type TablePage } from './table-page';

export interface Column<Row> {
  label: string;
  cell: (row: Row) => ReactNode;
  value?: (row: Row) => SortValue;
  className?: string;
  hideLabel?: boolean;
}
interface Filter<Row> {
  label: string;
  items: { label: string; value: string }[];
  match: (row: Row, value: string) => boolean;
}
interface Sort {
  label: string;
  descending: boolean;
}

function Choice({
  label,
  items,
  value,
  change,
  small = false,
}: {
  label: string;
  items: { label: string; value: string }[];
  value: string;
  change: (value: string) => void;
  small?: boolean;
}) {
  return (
    <Select
      items={items}
      value={value}
      onValueChange={(next) => change(next ?? '')}
    >
      <SelectTrigger aria-label={label} size={small ? 'sm' : 'default'}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent alignItemWithTrigger={false}>
        <SelectGroup>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

function Heading<Row>({
  column,
  sort,
  toggle,
}: {
  column: Column<Row>;
  sort?: Sort;
  toggle: () => void;
}) {
  const { label, value, className, hideLabel } = column;
  const active = sort?.label === label ? sort : undefined;
  if (!value)
    return (
      <TableHead className={className}>
        <span className={hideLabel ? 'sr-only' : 'text-muted-foreground'}>
          {label}
        </span>
      </TableHead>
    );
  return (
    <TableHead
      className={className}
      aria-sort={
        active ? (active.descending ? 'descending' : 'ascending') : undefined
      }
    >
      <Button variant="quiet" size="xs" className="-mx-2" onClick={toggle}>
        {label}
        <Icon
          icon={
            active
              ? active.descending
                ? ArrowDown01Icon
                : ArrowUp01Icon
              : UnfoldMoreIcon
          }
          size={UI.small}
        />
      </Button>
    </TableHead>
  );
}

function Pager<Row>({
  view,
  size,
  noun,
  move,
  resize,
}: {
  view: TablePage<Row>;
  size: number;
  noun: string;
  move: (page: number) => void;
  resize: (size: number) => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-5 py-3 text-xs text-muted-foreground tabular-nums max-sm:px-3.5">
      <span role="status">
        {view.total
          ? `${view.from} to ${view.to} of ${view.total} ${noun}`
          : `0 ${noun}`}
      </span>
      <div className="flex items-center gap-2">
        <span className="max-sm:sr-only">Rows per page</span>
        <Choice
          small
          label="Rows per page"
          items={TABLE_SIZES.map((count) => ({
            label: String(count),
            value: String(count),
          }))}
          value={String(size)}
          change={(value) => resize(Number(value))}
        />
        <span className="ml-2">
          Page {view.page + 1} of {view.pages}
        </span>
        <IconAction
          label="Previous page"
          icon={ArrowLeft01Icon}
          disabled={view.page === 0}
          onClick={() => move(view.page - 1)}
        />
        <IconAction
          label="Next page"
          icon={ArrowRight01Icon}
          disabled={view.page + 1 >= view.pages}
          onClick={() => move(view.page + 1)}
        />
      </div>
    </div>
  );
}

function NoMatches({ noun }: { noun: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon icon={Search01Icon} />
        </EmptyMedia>
        <EmptyTitle>No matching {noun}</EmptyTitle>
        <EmptyDescription>Try another search or filter.</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
}

function SearchBox({
  noun,
  value,
  change,
}: {
  noun: string;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <InputGroup className="w-56 max-sm:w-auto max-sm:min-w-40 max-sm:flex-1">
      <InputGroupInput
        aria-label={'Search ' + noun}
        placeholder={'Search ' + noun}
        value={value}
        type="search"
        onChange={(event) => change(event.target.value)}
      />
      <InputGroupAddon>
        <Icon icon={Search01Icon} />
      </InputGroupAddon>
    </InputGroup>
  );
}

interface Props<Row> {
  label: string;
  noun: string;
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  rows: Row[];
  columns: Column<Row>[];
  rowKey: (row: Row) => string;
  text: (row: Row) => string;
  filter?: Filter<Row>;
  empty?: ReactNode;
  pageSize?: number;
  tableClass?: string;
  rowClass?: string;
}
function Grid<Row>({
  label,
  rows,
  columns,
  rowKey,
  tableClass,
  rowClass,
  sort,
  toggle,
}: Pick<
  Props<Row>,
  'label' | 'rows' | 'columns' | 'rowKey' | 'tableClass' | 'rowClass'
> & { sort?: Sort; toggle: (label: string) => void }) {
  return (
    <Table
      aria-label={label}
      className={cn(
        'max-sm:[&_tr>*]:px-2 max-sm:[&_tr>*:first-child]:pl-3.5 max-sm:[&_tr>*:last-child]:pr-3.5 @xl/table:[&_tr>*:first-child]:pl-5 @xl/table:[&_tr>*:last-child]:pr-5',
        tableClass,
      )}
    >
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <Heading
              key={column.label}
              column={column}
              sort={sort}
              toggle={() => toggle(column.label)}
            />
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={rowKey(row)} className={rowClass}>
            {columns.map((column) => (
              <TableCell key={column.label} className={column.className}>
                {column.cell(row)}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function useTable<Row>({
  rows,
  columns,
  text,
  filter,
  pageSize = TABLE_SIZES[1],
}: Props<Row>) {
  const [term, setTerm] = useState('');
  const [choice, setChoice] = useState('');
  const [sort, setSort] = useState<Sort>();
  const [size, setSize] = useState<number>(pageSize);
  const [page, move] = useState(0);
  const view = tablePage(
    filter && choice ? rows.filter((row) => filter.match(row, choice)) : rows,
    {
      term,
      text,
      size,
      page,
      value: columns.find((column) => column.label === sort?.label)?.value,
      descending: sort?.descending,
    },
  );
  function toggle(label: string) {
    move(0);
    if (sort?.label !== label) setSort({ label, descending: false });
    else setSort(sort.descending ? undefined : { label, descending: true });
  }
  function search(value: string) {
    move(0);
    setTerm(value);
  }
  function choose(value: string) {
    move(0);
    setChoice(value);
  }
  function resize(count: number) {
    move(0);
    setSize(count);
  }
  return {
    ...{ term, choice, sort, size, view },
    ...{ toggle, search, choose, resize, move },
  };
}

export function DataTable<Row>(props: Props<Row>) {
  const { noun, title, description, action, rows, filter, empty } = props;
  const table = useTable(props);
  const { view } = table;
  return (
    <div className="min-w-0">
      <CardHeader className="flex flex-wrap items-center justify-between gap-3 py-4 max-sm:px-3.5">
        {title && (
          <div className="min-w-0 flex-1 basis-60">
            <CardTitle>{title}</CardTitle>
            {description && <CardDescription>{description}</CardDescription>}
          </div>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-3 max-sm:w-full">
          {!!rows.length && (
            <SearchBox noun={noun} value={table.term} change={table.search} />
          )}
          {!!rows.length && filter && (
            <Choice
              label={filter.label}
              items={filter.items}
              value={table.choice}
              change={table.choose}
            />
          )}
          {action}
        </div>
      </CardHeader>
      {!rows.length && empty}
      {!!rows.length &&
        (view.total ? (
          <Grid
            {...props}
            rows={view.rows}
            sort={table.sort}
            toggle={table.toggle}
          />
        ) : (
          <NoMatches noun={noun} />
        ))}
      {!!rows.length && (
        <Pager
          view={view}
          size={table.size}
          noun={noun}
          move={table.move}
          resize={table.resize}
        />
      )}
    </div>
  );
}
