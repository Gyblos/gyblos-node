import {
  Activity01Icon,
  ArrowRight01Icon,
  ArrowRight02Icon,
  Search01Icon,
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
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from './components/ui/card';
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
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from './components/ui/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from './components/ui/table';
import { BRAND_NAMES, UI } from './constants';
import type { Hit, Summary } from './data';
import { InferencePerformance } from './InferencePerformance';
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

function RequestTokens({ hit }: { hit: Hit }) {
  return (
    <TableCell className="hidden text-right tabular-nums @md/table:table-cell">
      {amount(
        hit.input === null || hit.output === null
          ? null
          : hit.input + hit.output,
      )}
      {hit.cachedInputTokens != null && (
        <span className="data-sub">{amount(hit.cachedInputTokens)} cached</span>
      )}
    </TableCell>
  );
}

function Requests({ rows, show }: { rows: Hit[]; show: (id: string) => void }) {
  return (
    <Table aria-label="Recent requests" className="@max-md/table:table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead>Model</TableHead>
          <TableHead className="hidden @2xl/table:table-cell">Source</TableHead>
          <TableHead className="@max-md/table:w-28">Status</TableHead>
          <TableHead className="hidden text-right @md/table:table-cell">
            Tokens
          </TableHead>
          <TableHead className="hidden text-right @lg/table:table-cell">
            Latency
          </TableHead>
          <TableHead className="hidden text-right @4xl/table:table-cell">
            Time
          </TableHead>
          <TableHead className="w-12">
            <span className="sr-only">Details</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((hit) => (
          <TableRow key={hit.id}>
            <TableCell>
              <strong
                className="data-name @max-md/table:max-w-full"
                title={hit.model}
              >
                {hit.model}
              </strong>
              <span className="data-sub whitespace-normal">
                {BRAND_NAMES[hit.provider]} · {fundingLabel(hit.funding)}
                {hit.heldMicros != null && hit.heldMicros > 0
                  ? ' · ' + creditAmount(hit.heldMicros) + ' on hold'
                  : hit.costMicros != null
                    ? ' · ' + creditAmount(hit.costMicros)
                    : ''}
              </span>
            </TableCell>
            <TableCell className="hidden @2xl/table:table-cell">
              <span className="data-name">{hit.name ?? 'Playground'}</span>
            </TableCell>
            <TableCell>
              <Outcome hit={hit} />
              <span className="data-sub tabular-nums @4xl/table:hidden">
                {new Date(hit.started).toLocaleTimeString('en-US', {
                  hour12: false,
                })}
              </span>
            </TableCell>
            <RequestTokens hit={hit} />
            <TableCell className="hidden text-right tabular-nums @lg/table:table-cell">
              {duration(hit.latency)}
            </TableCell>
            <TableCell className="hidden text-right tabular-nums @4xl/table:table-cell">
              {date(hit.started, true)}
            </TableCell>
            <TableCell className="text-right">
              <IconAction
                label={'View request ' + hit.id}
                icon={ArrowRight01Icon}
                onClick={() => show(hit.id)}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
export function History({
  recent,
  rows = recent,
  preview = false,
  filtered = false,
}: {
  recent: Hit[];
  rows?: Hit[];
  preview?: boolean;
  filtered?: boolean;
}) {
  const [selectedId, show] = useState<string>();
  const selected = recent.find((hit) => hit.id === selectedId);

  return (
    <Card className="gap-0 py-0">
      {preview && (
        <CardHeader className="items-center py-4">
          <CardTitle>Recent requests</CardTitle>
          <CardAction>
            <a
              href="#activity"
              className="inline-flex items-center gap-1 text-[13px] font-medium text-primary hover:underline"
            >
              View activity
              <Icon icon={ArrowRight02Icon} size={UI.small} />
            </a>
          </CardAction>
        </CardHeader>
      )}
      <CardContent className="px-0">
        {rows.length ? (
          <Requests
            rows={preview ? rows.slice(0, UI.spark) : rows}
            show={show}
          />
        ) : (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Icon icon={Activity01Icon} />
              </EmptyMedia>
              <EmptyTitle>
                {filtered ? 'No matching requests' : 'No requests yet'}
              </EmptyTitle>
              <EmptyDescription>
                {filtered
                  ? 'Try another search or status.'
                  : 'Send a message in Playground or call the API to see activity here.'}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </CardContent>
      {selected && <Details hit={selected} close={() => show(undefined)} />}
    </Card>
  );
}
export function Activity({ account }: { account: Summary }) {
  const [status, filter] = useState('');
  const [term, search] = useState('');
  const rows = account.recent.filter(
    (hit) =>
      (!status || hit.status === status) &&
      [hit.model, hit.provider, hit.name ?? 'Playground', hit.id]
        .join(' ')
        .toLowerCase()
        .includes(term.toLowerCase().trim()),
  );

  return (
    <>
      <PageHeader
        title="Activity"
        description="Inspect recent requests without storing prompts or responses."
      />
      <InferencePerformance report={account.performance} />
      <Breakdown account={account} />
      <section className="grid min-w-0 gap-3" aria-label="Request history">
        <div className="flex flex-wrap items-center gap-3">
          <InputGroup className="w-full sm:max-w-sm">
            <InputGroupInput
              aria-label="Search requests"
              placeholder="Search by model, key or ID"
              value={term}
              type="search"
              onChange={(event) => search(event.target.value)}
            />
            <InputGroupAddon>
              <Icon icon={Search01Icon} />
            </InputGroupAddon>
          </InputGroup>
          <Select
            items={statuses}
            value={status}
            onValueChange={(value) => filter(value ?? '')}
          >
            <SelectTrigger aria-label="Filter by status" className="min-w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              <SelectGroup>
                {statuses.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        <History
          recent={account.recent}
          rows={rows}
          filtered={!!term || !!status}
        />
        <p className="text-xs">
          Search covers the latest {LIMITS.history} requests within{' '}
          {LIMITS.month} days. Times use your local time zone.
        </p>
      </section>
    </>
  );
}
