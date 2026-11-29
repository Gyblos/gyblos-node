'use client';

// Owns the page's live refresh: while the tab is visible, the server sections are re-rendered in place
// once a minute (router.refresh: no reload, no scroll jump; figures roll to new values), and a tab
// that comes back after longer than that refreshes at once. Shows when the data was last fetched.
import NumberFlow from '@number-flow/react';
import { Clock3 } from 'lucide-react';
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
      className="inline-flex items-center gap-1.5 whitespace-nowrap text-dim"
      aria-live="off"
      aria-busy={pending}
      title={`Last update ${format.zoned(updatedAt)}`}
    >
      <Clock3 aria-hidden className="size-3.5 shrink-0" />
      <time
        dateTime={new Date(updatedAt).toISOString()}
        className="tabular-nums text-xs"
      >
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
