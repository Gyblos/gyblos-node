import {
  Alert02Icon,
  CheckmarkCircle02Icon,
  Clock01Icon,
  InformationCircleIcon,
} from '@hugeicons/core-free-icons';
import { HugeiconsIcon } from '@hugeicons/react';

import type { Operations, Report } from './report';
import { Card } from './ui';
import { RULES } from './validation';

interface HealthProps {
  network: Operations['network'];
  report: Report;
  now: number;
}
function deliveryState({ network, report, now }: HealthProps) {
  const status = network?.health;
  const source = status?.volume;
  const received = report.delivery;
  const cutoff = now - (now % RULES.day);
  if (status?.gap) return 'Source history gap';
  if (status?.scanned && now - status.scanned >= RULES.scanAge)
    return 'Scanner overdue';
  if (
    !source ||
    !received ||
    source.through !== cutoff ||
    received.through !== cutoff ||
    report.through !== cutoff
  )
    return 'Delivery unverified';
  if (
    source.acknowledged < source.total ||
    network?.queue?.lagging ||
    network?.queue?.erasing
  )
    return 'Delivery pending';
  if (!status.scanned || status.scanned > now || status.scanned < cutoff)
    return 'Delivery unverified';
  if (
    source.people !== received.people ||
    source.total !== received.total ||
    source.fingerprint !== received.fingerprint
  )
    return 'Delivery mismatch';
  return 'Delivery matched';
}

type Label =
  | ReturnType<typeof deliveryState>
  | 'Reconciliation required'
  | 'Settlement unverified'
  | 'Settlement pending'
  | 'Distribution matched'
  | 'Distribution pending';
function Status({ label }: { label: Label }) {
  const state = label.endsWith('matched')
    ? 'good'
    : label.endsWith('unverified')
      ? 'unknown'
      : label.endsWith('pending')
        ? 'waiting'
        : 'warning';
  const icons = {
    good: CheckmarkCircle02Icon,
    unknown: InformationCircleIcon,
    waiting: Clock01Icon,
    warning: Alert02Icon,
  };
  return (
    <strong data-state={state}>
      <HugeiconsIcon aria-hidden="true" icon={icons[state]} size={20} />
      {label}
    </strong>
  );
}
function Measures({ items }: { items: Record<string, number | string> }) {
  return (
    <dl>
      {Object.entries(items).map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value.toLocaleString('en-US')}</dd>
        </div>
      ))}
    </dl>
  );
}
const date = (value: number) => new Date(value).toISOString().split('T')[0];
const stamp = (value: number) =>
  new Date(value).toISOString().replace('T', ' ').split('.')[0] + ' UTC';
function amount(value: number | null, currency: 'USD' | 'USDC') {
  if (value === null) return '—';
  const integer = BigInt(value);
  const base = BigInt(RULES.micros);
  return (
    (integer / base).toLocaleString('en-US') +
    '.' +
    String(integer % base).padStart(RULES.precision, '0') +
    ' ' +
    currency
  );
}

function Settlement({ network, now }: HealthProps) {
  const entry = network?.settlement;
  const audit = entry?.through === now - (now % RULES.day) ? entry : null;
  const checked = audit?.asOf;
  const fresh = checked && checked <= now && checked >= now - RULES.auditAge;
  const settled = fresh && audit ? audit.settledAtomic : null;
  const difference =
    audit && settled !== null ? audit.approvedAtomic - settled : null;
  const status =
    network?.economics?.mismatch || audit?.mismatch
      ? 'Reconciliation required'
      : !audit || difference === null || !network?.money
        ? 'Settlement unverified'
        : difference > 0
          ? 'Settlement pending'
          : audit.distributed
            ? 'Distribution matched'
            : 'Distribution pending';

  return (
    <Card>
      <small>Managed payments</small>
      <Status label={status} />
      <p>
        {fresh
          ? 'Last reconciliation · ' + stamp(checked)
          : 'No current settlement evidence.'}
      </p>
      {audit ? (
        <Measures
          items={{
            'Captured calls': audit.requests,
            'Credit charges': amount(audit.capturedMicros, 'USD'),
            Approved: amount(audit.approvedAtomic, 'USDC'),
            Settled: amount(settled, 'USDC'),
            'Approved less settled': amount(difference, 'USDC'),
          }}
        />
      ) : (
        <p>Captures unavailable or below the reporting minimum.</p>
      )}
      <small>
        {network?.money
          ? 'Credit ledger balanced at the last balance snapshot.'
          : 'Credit ledger unverified.'}{' '}
        A voucher authorizes a batch. Finalized transfers confirm distribution.
        Direct Iroh runs use the private benchmark.
      </small>
    </Card>
  );
}

function Delivery(props: HealthProps) {
  const { network, report, now } = props;
  const data = network?.health;
  const source = data?.volume;
  const received = report.delivery;
  const cutoff = now - (now % RULES.day);
  const current =
    received &&
    source &&
    received.through === cutoff &&
    source.through === cutoff &&
    report.through === cutoff;
  return (
    <Card>
      <small>Event delivery</small>
      <Status label={deliveryState(props)} />
      <p>
        {data?.scanned && data.scanned <= now
          ? 'Last complete scan · ' + stamp(data.scanned)
          : 'No current scan timestamp.'}
      </p>
      {data?.gap && data.gap <= now ? (
        <mark>
          Source window exceeded or unconfirmed work expired on {date(data.gap)}
          .
        </mark>
      ) : null}
      {current ? (
        <Measures
          items={{
            Coverage: (received.total / source.total).toLocaleString('en-US', {
              style: 'percent',
              maximumFractionDigits: RULES.precision,
            }),
            'Pending delivery': source.total - source.acknowledged,
            Expected: source.total,
            Received: received.total,
            'Waiting to stage': source.total - source.staged,
            'Awaiting acknowledgement': source.staged - source.acknowledged,
            'Duplicates ignored': received.duplicates,
            'Delayed at least one hour': received.late,
          }}
        />
      ) : (
        <p>
          Counts unavailable or below the reporting minimum. Both sources must
          cover the same day.
        </p>
      )}
      <small>
        Checks signups, key changes, successful API and Playground calls, orders
        and posted credits from consenting accounts. Matching totals and event
        times can still miss late source records.
      </small>
    </Card>
  );
}
export function DataHealth(props: HealthProps) {
  const { network, report, now } = props;
  const cutoff = now - (now % RULES.day);
  const prepared = [report.preparedAt, network?.preparedAt].filter(
    (value) => value !== undefined,
  );
  return (
    <section id="health">
      <h2>Data Health</h2>
      <p>
        {date(cutoff - RULES.day)} UTC · Previous complete day across all
        providers
      </p>
      {prepared.length ? (
        <small>
          Prepared at {stamp(Math.min(...prepared))} · Oldest aggregate shown.
          Balances and settlements have separate timestamps.
        </small>
      ) : null}
      <div className="pair">
        <Delivery {...props} />
        <Settlement {...props} />
      </div>
    </section>
  );
}
