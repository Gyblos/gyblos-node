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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table';

function Timings({ data }: { data: Breakdown }) {
  const rows = [
    ['First output', data.first],
    ['First answer text', data.text],
    ['First reasoning', data.reasoning],
    ['First tool', data.tool],
    ['Total duration', data.duration],
    ['Decode (tokens/s)', data.tps],
    ['Interrupted · first output', data.interruptedFirst],
    ['Cancelled · first output', data.cancelledFirst],
  ] as const;
  return (
    <>
      <p>
        {data.total} requests · {data.success} confirmed successes ·{' '}
        {data.errors} errors · {data.interrupted} interrupted · {data.cancelled}{' '}
        cancelled ({data.beforeOutput} before output)
      </p>
      <p>
        {data.missing} missing observations · {data.incomplete} pending or
        incomplete · {data.review} under review
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Metric (ms unless stated)</TableHead>
            <TableHead>Samples / eligible</TableHead>
            {OBSERVATION.ranks.map((rank) => (
              <TableHead key={rank}>p{rank}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(([label, metric]) => (
            <TableRow key={label}>
              <TableCell>{label}</TableCell>
              <TableCell>
                {metric.samples} / {metric.eligible}
                {metric.low && metric.samples > 0 ? ' *' : ''}
              </TableCell>
              {(['p50', 'p90', 'p95', 'p99'] as const).map((key) => (
                <TableCell key={key}>
                  {metric[key]?.toLocaleString() ?? '—'}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p>
        Reported subsets · {data.cached ?? '—'} cached input tokens ·{' '}
        {data.reasoningTokens ?? '—'} reasoning tokens
      </p>
      <p className="text-muted-foreground">
        * Fewer than {OBSERVATION.small} samples. Tail estimates can vary
        widely. A dash indicates unavailable data.
      </p>
    </>
  );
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
    ...report.groups.map(({ label }) => ({ label, value: label })),
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Icon icon={Activity01Icon} />
          Inference performance
        </CardTitle>
        <CardDescription>
          Gateway entry to observed output over 30 UTC days. Successful streams
          only, except total duration and the two partial stream rows.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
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
        {report.truncated && (
          <p>Showing the {OBSERVATION.groups} largest segments.</p>
        )}
        <Timings data={group?.metrics ?? report.overall} />
        {!group &&
          report.access.map((row) => (
            <p key={row.kind + row.code}>
              {row.kind === OBSERVATION.models
                ? 'Model list'
                : 'Before admission'}{' '}
              · HTTP {row.code} · {row.total}
            </p>
          ))}
      </CardContent>
    </Card>
  );
}
