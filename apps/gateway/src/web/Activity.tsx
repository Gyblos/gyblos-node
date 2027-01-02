import {
  Activity01Icon,
  ArrowRight01Icon,
  ArrowRight02Icon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { LIMITS, RESULT } from '../constants';
import { Breakdown } from './Breakdown';
import {
  amount,
  Copy,
  date,
  duration,
  Icon,
  IconAction,
  PageHeader,
} from './common';
import { Badge } from './components/ui/badge';
import { Card } from './components/ui/card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './components/ui/empty';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from './components/ui/sheet';
import { BRAND_NAMES, TABLE_SIZES, UI } from './constants';
import type { Hit, Summary } from './data';
import { DataTable, type Column } from './DataTable';
import { InferencePerformance } from './InferencePerformance';
import { ModelName } from './ModelMark';
import { creditAmount, fundingLabel } from './view';

const labels = {
  [RESULT.OK]: 'Success',
  [RESULT.ERROR]: 'Failed',
  [RESULT.INTERRUPTED]: 'Interrupted',
  [RESULT.CANCELLED]: 'Cancelled',
  [RESULT.RUNNING]: 'Running',
} as const;

const statuses = [
  { label: 'All statuses', value: '' },
  ...Object.entries(labels).map(([value, label]) => ({ value, label })),
];
const outcomes = {
  [RESULT.OK]: 'success',
  [RESULT.ERROR]: 'destructive',
  [RESULT.INTERRUPTED]: 'warning',
  [RESULT.CANCELLED]: 'secondary',
  [RESULT.RUNNING]: 'accent',
} as const;
function Outcome({ hit }: { hit: Hit }) {
  return (
    <Badge variant={outcomes[hit.status]}>
      <span className="size-1.5 rounded-full bg-current" />
      {labels[hit.status]}
    </Badge>
  );
}
function Details({ hit, close }: { hit: Hit; close: () => void }) {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent className="overflow-y-auto data-[side=right]:w-[min(30rem,100vw)] sm:data-[side=right]:max-w-lg">
        <SheetHeader className="gap-1 border-b px-5 py-5">
          <SheetTitle>Request details</SheetTitle>
          <SheetDescription>
            Timing and usage for this request.
          </SheetDescription>
        </SheetHeader>
        <dl className="details px-5 py-2">
          <dt>Request ID</dt>
          <dd className="flex items-center gap-1">
            <code>{hit.id}</code>
            <Copy text={hit.id} compact label="Copy request ID" />
          </dd>
          <dt>Time</dt>
          <dd>{date(hit.started, true)}</dd>
          <dt>Result</dt>
          <dd>
            <Outcome hit={hit} />
            {hit.code && <code>HTTP {hit.code}</code>}
          </dd>
          <dt>Provider</dt>
          <dd>{BRAND_NAMES[hit.provider]}</dd>
          <dt>Funding</dt>
          <dd>{fundingLabel(hit.funding)}</dd>
          <dt>Model</dt>
          <dd>
            <code>{hit.model}</code>
          </dd>
          <dt>Source</dt>
          <dd>{hit.name ?? 'Playground'}</dd>
          {hit.costMicros != null && (
            <>
              <dt>Credit charge</dt>
              <dd>{creditAmount(hit.costMicros)}</dd>
            </>
          )}
          {hit.heldMicros != null && hit.heldMicros > 0 && (
            <>
              <dt>On hold</dt>
              <dd>{creditAmount(hit.heldMicros)}</dd>
            </>
          )}
          <dt>Input tokens</dt>
          <dd>{amount(hit.input)}</dd>
          <dt>Cached input tokens</dt>
          <dd>{amount(hit.cachedInputTokens ?? null)}</dd>
          <dt>Output tokens</dt>
          <dd>{amount(hit.output)}</dd>
          <dt>First token</dt>
          <dd>{duration(hit.ttft)}</dd>
          <dt>Total time</dt>
          <dd>{duration(hit.latency)}</dd>
        </dl>
        <p className="border-t px-5 py-4 text-[13px]">
          A dash means the value was unavailable. The activity log does not
          store message content.
        </p>
      </SheetContent>
    </Sheet>
  );
}

function source(hit: Hit) {
  return hit.name ?? 'Playground';
}
function tokens(hit: Hit) {
  return hit.input === null || hit.output === null
    ? null
    : hit.input + hit.output;
}
function charge(hit: Hit) {
  if (hit.heldMicros != null && hit.heldMicros > 0)
    return creditAmount(hit.heldMicros) + ' on hold';
  return hit.costMicros == null ? '' : creditAmount(hit.costMicros);
}
const columns: Column<Hit>[] = [
  {
    label: 'Model',
    value: (hit) => hit.model,
    cell: (hit) => (
      <ModelName model={hit.model}>
        <span className="data-sub">{BRAND_NAMES[hit.provider]}</span>
      </ModelName>
    ),
  },
  {
    label: 'Source',
    className: 'hidden @2xl/table:table-cell',
    value: source,
    cell: (hit) => <span className="data-name">{source(hit)}</span>,
  },
  {
    label: 'Status',
    value: (hit) => labels[hit.status],
    cell: (hit) => (
      <>
        <Outcome hit={hit} />
        <span className="data-sub tabular-nums @5xl/table:hidden">
          {new Date(hit.started).toLocaleTimeString('en-US', {
            hour12: false,
          })}
        </span>
      </>
    ),
  },
  {
    label: 'Tokens',
    className: 'hidden text-right tabular-nums @md/table:table-cell',
    value: tokens,
    cell: (hit) => (
      <>
        {amount(tokens(hit))}
        {hit.cachedInputTokens != null && (
          <span className="data-sub">
            {amount(hit.cachedInputTokens)} cached
          </span>
        )}
      </>
    ),
  },
  {
    label: 'Funding',
    className: 'hidden @3xl/table:table-cell',
    value: (hit) => fundingLabel(hit.funding),
    cell: (hit) => (
      <>
        {fundingLabel(hit.funding)}
        {charge(hit) && (
          <span className="data-sub tabular-nums">{charge(hit)}</span>
        )}
      </>
    ),
  },
  {
    label: 'Latency',
    className: 'hidden text-right tabular-nums @lg/table:table-cell',
    value: (hit) => hit.latency,
    cell: (hit) => duration(hit.latency),
  },
  {
    label: 'Time',
    className: 'hidden text-right tabular-nums @5xl/table:table-cell',
    value: (hit) => hit.started,
    cell: (hit) => date(hit.started, true),
  },
];

export function History({
  recent,
  preview = false,
}: {
  recent: Hit[];
  preview?: boolean;
}) {
  const [selectedId, show] = useState<string>();
  const selected = recent.find((hit) => hit.id === selectedId);

  return (
    <Card className="gap-0 py-0">
      <DataTable
        label="Recent requests"
        noun="requests"
        title="Recent requests"
        rows={recent}
        rowKey={(hit) => hit.id}
        text={(hit) =>
          [hit.model, BRAND_NAMES[hit.provider], source(hit), hit.id].join(' ')
        }
        filter={{
          label: 'Filter by status',
          items: statuses,
          match: (hit, status) => hit.status === status,
        }}
        pageSize={preview ? UI.spark : TABLE_SIZES[1]}
        columns={[
          ...columns,
          {
            label: 'Details',
            hideLabel: true,
            className: 'w-12 text-right',
            cell: (hit) => (
              <IconAction
                label={'View request ' + hit.id}
                icon={ArrowRight01Icon}
                onClick={() => show(hit.id)}
              />
            ),
          },
        ]}
        action={
          preview && (
            <a
              href="#activity"
              className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
            >
              View activity
              <Icon icon={ArrowRight02Icon} size={UI.small} />
            </a>
          )
        }
        empty={
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Icon icon={Activity01Icon} />
              </EmptyMedia>
              <EmptyTitle>No requests yet</EmptyTitle>
              <EmptyDescription>
                Send a message in Playground or call the API to see activity
                here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        }
      />
      {selected && <Details hit={selected} close={() => show(undefined)} />}
    </Card>
  );
}
export function Activity({ account }: { account: Summary }) {
  return (
    <>
      <PageHeader
        title="Activity"
        description="Inspect recent requests without storing prompts or responses."
      />
      <InferencePerformance report={account.performance} />
      <Breakdown account={account} />
      <section className="grid min-w-0 gap-3" aria-label="Request history">
        <History recent={account.recent} />
        <p className="text-xs">
          Search covers the latest {LIMITS.history} requests within{' '}
          {LIMITS.month} days. Times use your local time zone.
        </p>
      </section>
    </>
  );
}
