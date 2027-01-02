import { useState } from 'react';

import { LIMITS } from '../constants';
import type { Breakdown, PerformanceReport } from '../performance';
import { amount, duration } from './common';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from './components/ui/card';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from './components/ui/select';
import { UI } from './constants';
import { DataTable, type Column } from './DataTable';

const ranks = ['p50', 'p90', 'p95', 'p99'] as const;
interface Row {
  name: string;
  metric: Breakdown['first'];
  format: (value: number | null) => string;
}
function speed(value: number | null) {
  return value === null ? '—' : amount(value) + ' tokens/s';
}
const columns: Column<Row>[] = [
  {
    label: 'Metric',
    value: (row) => row.name,
    cell: (row) => row.name,
  },
  ...ranks.map((rank) => ({
    label: rank,
    className: 'text-right tabular-nums',
    cell: ({ metric, format }: Row) => format(metric[rank]),
  })),
  {
    label: 'Samples',
    className: 'text-right tabular-nums',
    value: (row) => row.metric.samples,
    cell: ({ metric }) => (
      <>
        {amount(metric.samples)}
        {metric.samples < metric.eligible && ' of ' + amount(metric.eligible)}
        {metric.low && <span className="data-sub">Few samples</span>}
      </>
    ),
  },
];
function Totals({ data }: { data: Breakdown }) {
  const totals = [
    {
      name: 'Success rate',
      value: data.total
        ? ((UI.pct * data.success) / data.total).toFixed(1) + '%'
        : '—',
      detail: amount(data.success) + ' of ' + amount(data.total),
    },
    {
      name: 'Not completed',
      value: amount(data.errors + data.interrupted + data.cancelled),
      detail:
        amount(data.errors) +
        ' failed, ' +
        amount(data.interrupted + data.cancelled) +
        ' stopped',
    },
    {
      name: 'First output',
      value: duration(data.first.p50),
      detail: 'p95 ' + duration(data.first.p95),
    },
    {
      name: 'Speed',
      value: speed(data.tps.p50),
      detail: 'Median',
    },
  ];
  return (
    <div className="grid grid-cols-1 divide-y border-t min-[30rem]:grid-cols-2 lg:grid-cols-4 lg:divide-x lg:divide-y-0">
      {totals.map(({ name, value, detail }) => (
        <div key={name} className="summary-cell">
          <span>{name}</span>
          <strong>{value}</strong>
          <small>{detail}</small>
        </div>
      ))}
    </div>
  );
}
function Timings({ data }: { data: Breakdown }) {
  const rows: Row[] = [
    { name: 'First output', metric: data.first, format: duration },
    { name: 'First answer text', metric: data.text, format: duration },
    { name: 'First reasoning', metric: data.reasoning, format: duration },
    { name: 'First tool call', metric: data.tool, format: duration },
    { name: 'Total duration', metric: data.duration, format: duration },
    { name: 'Speed', metric: data.tps, format: speed },
    {
      name: 'First output, interrupted',
      metric: data.interruptedFirst,
      format: duration,
    },
    {
      name: 'First output, cancelled',
      metric: data.cancelledFirst,
      format: duration,
    },
  ];
  return (
    <DataTable
      label="Inference timings"
      noun="metrics"
      title="Timings"
      rows={rows.filter(({ metric }) => metric.eligible > 0)}
      columns={columns}
      pageSize={UI.spark}
      rowKey={(row) => row.name}
      text={(row) => row.name}
      empty={
        <p className="px-5 pb-5 text-[13px] max-sm:px-3.5">No timings yet.</p>
      }
    />
  );
}
function segmentName(label: string) {
  return label.replace(' \u00b7 ', ': ');
}
export function InferencePerformance({
  report,
}: {
  report?: PerformanceReport | null;
}) {
  const [selected, setSelected] = useState('');
  if (report === undefined) return null;
  if (report === null)
    return (
      <Card>
        <CardHeader>
          <CardTitle>Inference metrics unavailable</CardTitle>
        </CardHeader>
      </Card>
    );
  const group = report.groups.find((item) => item.label === selected);
  const items = [
    { label: 'All requests', value: '' },
    ...report.groups.map(({ label }) => ({
      label: segmentName(label),
      value: label,
    })),
  ];
  return (
    <Card className="pb-0">
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-40">
          <CardTitle>Inference performance</CardTitle>
          <CardDescription>Last {LIMITS.month} days</CardDescription>
        </div>
        <Select
          items={items}
          value={group?.label ?? ''}
          onValueChange={(value) => setSelected(value ?? '')}
        >
          <SelectTrigger
            aria-label="Segment inference performance"
            className="max-w-full"
          >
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
      </CardHeader>
      <CardContent className="px-0">
        <Totals data={group?.metrics ?? report.overall} />
        <div className="border-t">
          <Timings data={group?.metrics ?? report.overall} />
        </div>
      </CardContent>
    </Card>
  );
}
