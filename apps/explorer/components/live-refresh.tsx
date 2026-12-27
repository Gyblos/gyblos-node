'use client';

import NumberFlow from '@number-flow/react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';

import { LIVE } from '../lib/constants';
import { refreshAgeParts, zoneFormat } from '../lib/format';
import { cx } from './board/cx';
import { Icon } from './board/icon';
import { RefreshIcon } from './icons';

export const RefreshMark = ({ pending }: { pending: boolean }) => (
  <Icon
    icon={RefreshIcon}
    className={cx(
      'size-3.5 shrink-0',
      pending && 'animate-spin motion-reduce:animate-none',
    )}
  />
);

export function LiveRefresh({
  updatedAt,
  zone,
}: {
  updatedAt: number;
  zone: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const attemptedAt = useRef(updatedAt);
  const [now, setNow] = useState(updatedAt);
  const format = useMemo(() => zoneFormat(zone), [zone]);

  useEffect(() => {
    attemptedAt.current = updatedAt;
    const refresh = () => {
      attemptedAt.current = Date.now();
      startTransition(() => router.refresh());
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh();
    }, LIVE.refreshMs);
    const label = window.setInterval(() => setNow(Date.now()), LIVE.tickMs);
    const onVisible = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - attemptedAt.current >= LIVE.refreshMs
      )
        refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      window.clearInterval(label);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [router, updatedAt]);

  const age = refreshAgeParts(now - updatedAt);
  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap"
      aria-live="off"
      aria-busy={pending}
      title={`Last update ${format.zoned(updatedAt)}`}
    >
      <RefreshMark pending={pending} />
      <span>
        Updated{' '}
        <time dateTime={new Date(updatedAt).toISOString()}>
          {age ? (
            <NumberFlow
              value={age.n}
              suffix={`${age.unit} ago`}
              locales="en-US"
            />
          ) : (
            'just now'
          )}
        </time>
      </span>
    </span>
  );
}
