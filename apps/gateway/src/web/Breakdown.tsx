import type { ReactNode } from 'react';

import { LIMITS, PLAYGROUND } from '../constants';
import { amount, duration } from './common';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from './components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs';
import { BRAND_NAMES } from './constants';
import type { Summary } from './data';
import { DataTable, type Column } from './DataTable';
import { ModelName } from './ModelMark';

type Group = Summary['byModel'][number] | Summary['byKey'][number];

const percent = new Intl.NumberFormat('en-US', {
  style: 'percent',
  maximumFractionDigits: 1,
});

function label(row: Group) {
  if ('model' in row)
    return {
      id: row.provider + '/' + row.model,
      name: row.model,
      sub: BRAND_NAMES[row.provider],
    };
  return {
    id: row.keyId,
    name: row.keyId === PLAYGROUND ? 'Playground' : (row.name ?? 'Deleted key'),
    sub: row.tail ? '••••' + row.tail : 'Console',
  };
}
function Metric({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: ReactNode;
}) {
  return (
    <>
      <span
        className="hidden text-xs text-muted-foreground @max-xl/table:block"
        aria-hidden="true"
      >
        {label}
      </span>
      {value}
      {children && <span className="data-sub">{children}</span>}
    </>
  );
}
function cacheShare(row: Group) {
  return row.cachedInputTokens != null && row.cacheReportedInputTokens
    ? row.cachedInputTokens / row.cacheReportedInputTokens
    : null;
}
const numeric = 'text-right tabular-nums';
const measures: Column<Group>[] = [
  {
    label: 'Requests',
    className: numeric,
    value: (row) => row.total,
    cell: (row) => (
      <Metric label="Requests" value={amount(row.total)}>
        {amount(row.success)} successful
      </Metric>
    ),
  },
  {
    label: 'Tokens in',
    className: numeric,
    value: (row) => row.input,
    cell: (row) => (
      <Metric label="Tokens in" value={amount(row.input)}>
        {amount(row.output)} out
      </Metric>
    ),
  },
  {
    label: 'Cached input',
    className: numeric,
    value: cacheShare,
    cell: (row) => {
      const share = cacheShare(row);
      return (
        <Metric
          label="Cached input"
          value={share === null ? '—' : percent.format(share)}
        >
          {row.cacheReportedRequests != null &&
            amount(row.cacheReportedRequests) +
              ' of ' +
              amount(row.total) +
              ' requests'}
        </Metric>
      );
    },
  },
  {
    label: 'Avg. first token',
    className: numeric,
    value: (row) => row.ttft,
    cell: (row) => (
      <Metric label="First token" value={duration(row.ttft)}>
        {duration(row.latency)} total
      </Metric>
    ),
  },
];
function GroupTable({ rows, keys }: { rows: Group[]; keys: boolean }) {
  return (
    <>
      <DataTable
        label={keys ? 'Usage by API key' : 'Usage by model'}
        noun={keys ? 'keys' : 'models'}
        rows={rows}
        rowKey={(row) => label(row).id}
        text={(row) => label(row).name + ' ' + label(row).sub}
        columns={[
          {
            label: keys ? 'API key' : 'Model',
            className: '@max-xl/table:col-span-full',
            value: (row) => label(row).name,
            cell: (row) => {
              const { name, sub } = label(row);
              const detail = <span className="data-sub">{sub}</span>;
              return 'model' in row ? (
                <ModelName model={name}>{detail}</ModelName>
              ) : (
                <>
                  <strong className="data-name" title={name}>
                    {name}
                  </strong>
                  {detail}
                </>
              );
            },
          },
          ...measures,
        ]}
        tableClass="@max-xl/table:block @max-xl/table:[&_tbody]:block @max-xl/table:[&_td]:px-0! @max-xl/table:[&_td]:py-1 @max-xl/table:[&_td]:text-left @max-xl/table:[&_td]:whitespace-normal @max-xl/table:[&_thead]:block @max-xl/table:[&_thead_tr]:flex @max-xl/table:[&_thead_tr]:flex-wrap @max-xl/table:[&_th]:h-8 @max-xl/table:[&_th]:content-center @max-xl/table:[&_thead_tr]:bg-muted"
        rowClass="@max-xl/table:grid @max-xl/table:grid-cols-2 @max-xl/table:gap-x-2 @max-xl/table:px-4 @max-xl/table:py-3"
      />
      <p className="border-t px-5 py-3 text-xs max-sm:px-3.5">
        Cached input is the share of input tokens read from cache across
        requests that reported cache usage. Timing averages include successful
        requests only.
      </p>
    </>
  );
}
export function Breakdown({ account }: { account: Summary }) {
  if (!account.byModel.length && !account.byKey.length) return null;
  return (
    <Card className="pb-0">
      <Tabs defaultValue="models" className="gap-0">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Usage breakdown</CardTitle>
            <CardDescription>Last {LIMITS.month} days in UTC</CardDescription>
          </div>
          <TabsList aria-label="Group usage">
            <TabsTrigger value="models">Models</TabsTrigger>
            <TabsTrigger value="keys">API keys</TabsTrigger>
          </TabsList>
        </CardHeader>
        <CardContent className="min-w-0 px-0">
          <TabsContent value="models">
            <GroupTable rows={account.byModel} keys={false} />
          </TabsContent>
          <TabsContent value="keys">
            <GroupTable rows={account.byKey} keys />
          </TabsContent>
        </CardContent>
      </Tabs>
    </Card>
  );
}
