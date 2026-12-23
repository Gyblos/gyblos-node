'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useTransition } from 'react';

import { TIME_ZONE, type TimeZoneMode } from '../lib/constants';
import { storeCookie } from '../lib/cookie';
import {
  effectiveMode,
  needsZoneSync,
  serializeTimeZone,
  switchLabel,
  zoneName,
  type TimeZonePreference,
} from '../lib/time-zone';
import { Button } from './board/button';
import { Icon } from './board/icon';
import { TimeIcon } from './icons';

const OPTIONS: [
  { value: TimeZoneMode; label: string },
  { value: TimeZoneMode; label: string },
] = [
  { value: TIME_ZONE.modes.LOCAL, label: 'Local' },
  { value: TIME_ZONE.modes.UTC, label: 'UTC' },
];

function browserZone(): string | null {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone ? zoneName(zone) : null;
}

const store = (mode: TimeZoneMode, local: string) =>
  storeCookie(
    TIME_ZONE.cookie,
    encodeURIComponent(serializeTimeZone(mode, local)),
  );

export function TimeZoneControl({
  preference,
  label,
}: {
  preference: TimeZonePreference;
  label: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const synced = useRef(false);
  const refresh = () => startTransition(() => router.refresh());

  useEffect(() => {
    if (synced.current) return;
    synced.current = true;
    const detected = browserZone();
    if (detected && needsZoneSync(preference, detected))
      if (store(preference.mode, detected)) refresh();
  });

  const choose = (mode: TimeZoneMode) => {
    const zone = browserZone() ?? preference.local ?? TIME_ZONE.utc;
    if (store(mode, zone)) refresh();
  };
  const mode = effectiveMode(preference);
  const [local, utc] = OPTIONS;
  const [current, other] =
    mode === TIME_ZONE.modes.UTC ? [utc, local] : [local, utc];

  return (
    <span
      className="inline-flex items-center gap-1.5 whitespace-nowrap"
      aria-busy={pending}
    >
      <Icon icon={TimeIcon} className="size-3.5 shrink-0" />
      Times in {label}
      <Button
        variant="text"
        aria-label={switchLabel(current.label, other.label, label)}
        onClick={() => choose(other.value)}
      >
        Use {other.label === 'UTC' ? 'UTC' : 'local time'}
      </Button>
    </span>
  );
}
