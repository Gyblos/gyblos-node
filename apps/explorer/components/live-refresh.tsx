'use client';

import NumberFlow from '@number-flow/react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, useTransition } from 'react';

import { LIVE } from '../lib/constants';
import { refreshAgeParts, zoneFormat } from '../lib/format';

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
      className="whitespace-nowrap"
      aria-live="off"
      aria-busy={pending}
      title={`Last update ${format.zoned(updatedAt)}`}
    >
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
  );
}
