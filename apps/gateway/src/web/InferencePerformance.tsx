import { Activity01Icon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { OBSERVATION } from '../constants';
import type { Breakdown, PerformanceReport } from '../performance';
import { Icon } from './common';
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
import { DataTable, type Column } from './DataTable';

const ranks = ['p50', 'p90', 'p95', 'p99'] as const;
type Row = readonly [name: string, metric: Breakdown['first']];
const columns: Column<Row>[] = [
  {
    label: 'Metric (ms unless stated)',
    value: ([name]) => name,
    cell: ([name]) => name,
  },
  ...ranks.map((rank) => ({
    label: rank,
    className: 'text-right tabular-nums',
    value: ([, metric]: Row) => metric[rank],
    cell: ([, metric]: Row) => metric[rank]?.toLocaleString() ?? '—',
  })),
  {
    label: 'Samples / eligible',
    className: 'text-right tabular-nums',
    value: ([, metric]) => metric.samples,
    cell: ([, metric]) =>
      `${metric.samples} / ${metric.eligible}` +
      (metric.low && metric.samples > 0 ? ' *' : ''),
  },
];
function Totals({ data }: { data: Breakdown }) {
  const totals = [
    ['Requests', data.total],
    ['Confirmed successes', data.success],
    ['Errors', data.errors],
    ['Interrupted', data.interrupted],
    ['Cancelled', data.cancelled],
    ['Cancelled before output', data.beforeOutput],
    ['Missing observations', data.missing],
    ['Pending or incomplete', data.incomplete],
    ['Under review', data.review],
    ['Cached input tokens', data.cached],
    ['Reasoning tokens', data.reasoningTokens],
  ] as const;
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 px-5 sm:grid-cols-3 lg:grid-cols-4">
      {totals.map(([name, value]) => (
        <div key={name} className="flex items-baseline justify-between gap-3">
          <dt className="text-[13px] text-muted-foreground">{name}</dt>
          <dd className="shrink-0 font-medium tabular-nums">
            {value?.toLocaleString() ?? '—'}
          </dd>
        </div>
      ))}
    </dl>
  );
}
function Timings({ data }: { data: Breakdown }) {
  const rows: Row[] = [
    ['First output', data.first],
    ['First answer text', data.text],
    ['First reasoning', data.reasoning],
    ['First tool', data.tool],
    ['Total duration', data.duration],
    ['Decode (tokens/s)', data.tps],
    ['First output, interrupted', data.interruptedFirst],
    ['First output, cancelled', data.cancelledFirst],
  ];
  return (
    <div>
      <DataTable
        label="Inference timings"
        noun="metrics"
        rows={rows}
        columns={columns}
        rowKey={([name]) => name}
        text={([name]) => name}
      />
      <p className="border-t px-5 py-3 text-xs">
        * Fewer than {OBSERVATION.small} samples. Tail estimates can vary
        widely. A dash indicates unavailable data.
      </p>
    </div>
  );
}
function Access({ rows }: { rows: PerformanceReport['access'] }) {
  if (!rows.length) return null;
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-2 px-5 text-[13px]">
      {rows.map((row) => (
        <div key={row.kind + row.code} className="flex gap-2">
          <dt className="text-muted-foreground">
            {row.kind === OBSERVATION.models
              ? 'Model list'
              : 'Before admission'}
            , HTTP {row.code}
          </dt>
          <dd className="font-medium tabular-nums">{row.total}</dd>
        </div>
      ))}
    </dl>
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
        <div className="min-w-0 flex-1 basis-80">
          <CardTitle className="flex items-center gap-2">
            <Icon icon={Activity01Icon} />
            Inference performance
          </CardTitle>
          <CardDescription>
            Gateway entry to observed output over 30 UTC days. Successful
            streams only, except total duration and the two partial stream rows.
          </CardDescription>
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
      <CardContent className="grid gap-4 px-0">
        {report.truncated && (
          <p className="px-5">
            Showing the {OBSERVATION.groups} largest segments.
          </p>
        )}
        <Totals data={group?.metrics ?? report.overall} />
        {!group && <Access rows={report.access} />}
        <Timings data={group?.metrics ?? report.overall} />
      </CardContent>
    </Card>
  );
}
