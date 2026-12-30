import { useState } from 'react';

import { LIMITS, PLAYGROUND } from '../constants';
import { amount, duration } from './common';
import { Button } from './components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from './components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './components/ui/tabs';
import { BRAND_NAMES, UI } from './constants';
import type { Summary } from './data';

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
function GroupRow({ row }: { row: Group }) {
  const { name, sub } = label(row);

  return (
    <TableRow className="@max-xl/table:grid @max-xl/table:grid-cols-2 @max-xl/table:gap-x-2 @max-xl/table:px-4 @max-xl/table:py-3">
      <TableCell className="@max-xl/table:col-span-full @max-xl/table:flex @max-xl/table:items-baseline @max-xl/table:gap-2">
        <strong
          className="data-name @max-xl/table:max-w-full @max-xl/table:whitespace-normal"
          title={name}
        >
          {name}
        </strong>
        <span className="data-sub">{sub}</span>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <span
          className="hidden text-xs text-muted-foreground @max-xl/table:block"
          aria-hidden="true"
        >
          Requests
        </span>
        {amount(row.total)}
        <span className="data-sub">{amount(row.success)} successful</span>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <span
          className="hidden text-xs text-muted-foreground @max-xl/table:block"
          aria-hidden="true"
        >
          Tokens in
        </span>
        {amount(row.input)}
        <span className="data-sub">{amount(row.output)} out</span>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <span
          className="hidden text-xs text-muted-foreground @max-xl/table:block"
          aria-hidden="true"
        >
          Cached input
        </span>
        {row.cachedInputTokens != null && row.cacheReportedInputTokens
          ? percent.format(row.cachedInputTokens / row.cacheReportedInputTokens)
          : '—'}
        {row.cacheReportedRequests != null && (
          <span className="data-sub">
            {amount(row.cacheReportedRequests)} of {amount(row.total)} requests
          </span>
        )}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        <span
          className="hidden text-xs text-muted-foreground @max-xl/table:block"
          aria-hidden="true"
        >
          First token
        </span>
        {duration(row.ttft)}
        <span className="data-sub">{duration(row.latency)} total</span>
      </TableCell>
    </TableRow>
  );
}
function GroupTable({ rows, keys }: { rows: Group[]; keys: boolean }) {
  const [all, expand] = useState(false);
  return (
    <>
      <Table
        className="@max-xl/table:block @max-xl/table:[&_td]:px-0 @max-xl/table:[&_td]:py-1 @max-xl/table:[&_td]:text-left @max-xl/table:[&_td]:whitespace-normal"
        aria-label={keys ? 'Usage by API key' : 'Usage by model'}
      >
        <TableHeader className="@max-xl/table:sr-only">
          <TableRow>
            <TableHead>{keys ? 'API key' : 'Model'}</TableHead>
            <TableHead className="text-right">Requests</TableHead>
            <TableHead className="text-right">Tokens in</TableHead>
            <TableHead className="text-right">Cached input</TableHead>
            <TableHead className="text-right">Avg. first token</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody className="@max-xl/table:block">
          {rows.slice(0, all ? rows.length : UI.spark).map((row) => (
            <GroupRow key={label(row).id} row={row} />
          ))}
        </TableBody>
      </Table>
      <CardFooter className="flex-wrap justify-between gap-2 py-3">
        <p className="text-xs">
          Cached input is the share of input tokens read from cache across
          requests that reported cache usage. Timing averages include successful
          requests only.
        </p>
        {rows.length > UI.spark && (
          <Button
            variant="link"
            size="sm"
            aria-expanded={all}
            onClick={() => expand(!all)}
          >
            {all ? 'Show less' : 'Show ' + rows.length}
          </Button>
        )}
      </CardFooter>
    </>
  );
}
export function Breakdown({ account }: { account: Summary }) {
  if (!account.byModel.length && !account.byKey.length) return null;
  return (
    <Card className="pb-0">
      <Tabs defaultValue="models" className="gap-4">
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <CardTitle>Usage breakdown</CardTitle>
            <CardDescription>Last {LIMITS.month} days · UTC</CardDescription>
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
