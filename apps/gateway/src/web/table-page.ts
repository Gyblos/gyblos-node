export type SortValue = string | number | null;
function compare(left: SortValue, right: SortValue, descending: boolean) {
  if (left === null || right === null)
    return Number(left === null) - Number(right === null);
  const order =
    typeof left === 'number' && typeof right === 'number'
      ? left - right
      : String(left).localeCompare(String(right));
  return descending ? -order : order;
}
export function tablePage<Row>(
  rows: Row[],
  {
    term,
    text,
    size,
    page,
    value,
    descending = false,
  }: {
    term: string;
    text: (row: Row) => string;
    size: number;
    page: number;
    value?: (row: Row) => SortValue;
    descending?: boolean;
  },
) {
  const query = term.trim().toLowerCase();
  const found = rows.filter((row) => text(row).toLowerCase().includes(query));
  if (value)
    found.sort((left, right) => compare(value(left), value(right), descending));
  const total = found.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(page, pages - 1);
  const start = current * size;
  const shown = found.slice(start, start + size);
  return {
    rows: shown,
    page: current,
    pages,
    total,
    from: total ? start + 1 : 0,
    to: start + shown.length,
  };
}
export type TablePage<Row> = ReturnType<typeof tablePage<Row>>;
