import Link from 'next/link';
import type { ReactNode } from 'react';

import { addressHref } from '../lib/config';
import { DATED_NOTE, UNAVAILABLE } from '../lib/constants';
import type { DiscoverySnapshot } from '../lib/discovery';
import type { ModelIdentity } from '../lib/discovery-shape';
import { uptimeFill } from '../lib/figures';
import { short } from '../lib/format';
import { modelView, type CatalogModels } from '../lib/model-catalog';
import { modelHref } from '../lib/offers';
import type { RangeDays } from '../lib/range';
import { requestTimeZone } from '../lib/request-time-zone';
import { WHOLE_PERCENT } from './board/constants';
import { cx } from './board/cx';
import { figureText } from './board/figure-text';
import { Icon, type Drawing } from './board/icon';
import { SURFACE } from './board/styles';
import { TextLink } from './board/text-link';
import { CopyButton } from './copy-button';
import { ForwardIcon, UnavailableIcon } from './icons';
import { ModelLogo } from './model-logo';
import { RetryButton } from './retry-button';

export const NONE = <span className="text-dim">–</span>;
export const PAIR =
  'grid gap-3 md:grid-cols-2 lg:gap-4 [&>*]:min-w-0 [&>*]:h-full';

export function Section({
  id,
  title,
  note,
  more,
  actions,
  first = false,
  children,
}: {
  id?: string;
  title: string;
  note?: ReactNode;
  more?: { href: string; label: string };
  actions?: ReactNode;
  first?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={cx(
        'flex min-w-0 scroll-mt-4 flex-col pt-[38px] md:pt-13',
        first && 'pt-5 md:pt-8',
      )}
    >
      <div className="mb-3 flex min-h-8 flex-wrap items-center gap-2 md:mb-4">
        <h2 className="shrink-0 text-base font-medium whitespace-nowrap">
          {title}
        </h2>
        {note ? (
          <small className="min-w-0 truncate pt-0.5 text-xs text-dim">
            {note}
          </small>
        ) : null}
        <div className="ml-auto flex max-w-full items-center gap-2">
          {actions}
          {more ? (
            <Link
              href={more.href}
              className="inline-flex h-8 items-center gap-[5px] whitespace-nowrap text-muted transition-colors duration-150 hover:text-ink"
            >
              {more.label}
              <Icon icon={ForwardIcon} className="size-[13px]" />
            </Link>
          ) : null}
        </div>
      </div>
      {children}
    </section>
  );
}

export function Columns({ children }: { children: ReactNode }) {
  return (
    <div className="grid md:grid-cols-2 md:gap-x-6 lg:gap-x-8 [&>*]:min-w-0">
      {children}
    </div>
  );
}

export function EmptyPanel({ children }: { children: ReactNode }) {
  return (
    <p
      data-surface=""
      className={cx(SURFACE.panel, 'px-3.5 py-4 text-muted md:px-5')}
    >
      {children}
    </p>
  );
}

export function Waiting({ className }: { className?: string }) {
  return (
    <div
      aria-busy="true"
      className={cx(
        SURFACE.panel,
        'h-40 animate-pulse motion-reduce:animate-none',
        className,
      )}
    >
      <span className="sr-only">Loading</span>
    </div>
  );
}

export function Unavailable({ children }: { children?: ReactNode }) {
  return (
    <div
      className={cx(
        SURFACE.panel,
        'flex flex-wrap items-center justify-between gap-3 px-3.5 py-4 text-muted md:px-5',
      )}
    >
      <p className="flex items-center gap-2">
        <Icon icon={UnavailableIcon} />
        <span>
          {UNAVAILABLE} {children}
        </span>
      </p>
      <RetryButton />
    </div>
  );
}

export async function DatedNote({
  snapshot,
}: {
  snapshot: Pick<DiscoverySnapshot, 'datedAt'>;
}) {
  if (!snapshot.datedAt) return null;
  const { format } = await requestTimeZone();
  return (
    <>
      {DATED_NOTE} {format.zoned(snapshot.datedAt)}
    </>
  );
}

export interface Fact {
  icon: Drawing;
  label: string;
  value: ReactNode;
}

export function FactList({ rows }: { rows: readonly Fact[] }) {
  return (
    <dl className={cx(SURFACE.panel, 'py-2.5')}>
      {rows.map(({ icon, label, value }) => (
        <div
          key={label}
          className="grid min-h-9 grid-cols-[104px_minmax(0,1fr)] items-center gap-3 px-3.5 py-0.5 md:grid-cols-[172px_minmax(0,1fr)] md:gap-4 md:px-5"
        >
          <dt className="flex items-center gap-2 text-dim">
            <Icon icon={icon} className="size-[15px] shrink-0 max-md:hidden" />
            {label}
          </dt>
          <dd className="min-w-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export const CODE = 'font-mono text-xs leading-5';

export function LongCode({
  value,
  label,
  href,
}: {
  value: string;
  label: string;
  href?: string;
}) {
  return (
    <span className={cx(CODE, 'wrap-anywhere')}>
      {href ? <TextLink href={href}>{value}</TextLink> : value}{' '}
      <CopyButton value={value} label={label} />
    </span>
  );
}

export function Addr({ value, href }: { value: string | null; href?: string }) {
  if (!value) return NONE;
  return (
    <TextLink href={href ?? addressHref(value)} title={value} className={CODE}>
      {short(value)}
    </TextLink>
  );
}

const priceText = (perMtok: number) => figureText(perMtok, 'price');

export function Price({
  value,
  from = false,
}: {
  value: number | null;
  from?: boolean;
}) {
  if (value === null) return NONE;
  return value === 0 ? (
    <span className="text-free-ink">Free</span>
  ) : (
    <span className="whitespace-nowrap">
      {from ? <span className="mr-0.5 text-xs text-dim">from </span> : null}
      {priceText(value)}
    </span>
  );
}

export function PricePair({
  input,
  output,
}: {
  input: number | null;
  output: number | null;
}) {
  if (input === 0 && output === 0) return <Price value={0} />;
  return (
    <>
      <span className="whitespace-nowrap">
        <Price value={input} /> <span className="text-dim">in</span>
      </span>
      <span className="whitespace-nowrap">
        <Price value={output} /> <span className="text-dim">out</span>
      </span>
    </>
  );
}

export function UptimeMeter({ ratio }: { ratio: number | null }) {
  if (ratio === null) return NONE;
  return (
    <span className="inline-flex items-center gap-2 align-top">
      <i aria-hidden className="flex gap-0.5">
        {uptimeFill(ratio).map((share, index) => (
          <b
            key={index}
            className="relative h-3 w-[3px] overflow-hidden rounded-[1px] bg-edge"
          >
            <i
              className="absolute inset-x-0 bottom-0 bg-money"
              style={{ height: `${share * WHOLE_PERCENT}%` }}
            />
          </b>
        ))}
      </i>
      {uptimeText(ratio)}
    </span>
  );
}

export const uptimeText = (ratio: number) =>
  `${Math.floor(ratio * WHOLE_PERCENT)}%`;

export function ModelName({
  days,
  modelId,
  variant,
  quantization,
  models,
}: ModelIdentity & {
  days?: RangeDays;
  models?: Readonly<CatalogModels>;
}) {
  const detail = [variant, quantization].filter(Boolean).join(' ');
  return (
    <span className="inline-flex max-w-72 items-center gap-[9px] align-top">
      <ModelLogo modelId={modelId} view={modelView(models, modelId)} />
      <TextLink
        href={modelHref({ modelId, variant, quantization }, days)}
        title={[modelId, detail].filter(Boolean).join(' ')}
        className="truncate"
      >
        {modelId}
        {detail ? <span className="ml-1.5 text-dim">{detail}</span> : null}
      </TextLink>
    </span>
  );
}
