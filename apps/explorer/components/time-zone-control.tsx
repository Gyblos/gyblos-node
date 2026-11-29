'use client';

import { Globe } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useTransition } from 'react';

import { TIME_ZONE, type TimeZoneMode } from '../lib/constants';
import {
  effectiveMode,
  needsZoneSync,
  serializeTimeZone,
  zoneName,
  type TimeZonePreference,
} from '../lib/time-zone';
import { SegmentedControl } from './board/segmented-control';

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

function store(mode: TimeZoneMode, local: string): boolean {
  const value = encodeURIComponent(serializeTimeZone(mode, local));
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${TIME_ZONE.cookie}=${value}; Path=/; Max-Age=${TIME_ZONE.maxAgeSeconds}; SameSite=Lax${secure}`;
  return document.cookie.split('; ').includes(`${TIME_ZONE.cookie}=${value}`);
}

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
      className="inline-flex items-center gap-1.5 text-xs text-dim"
      aria-busy={pending}
      title={`Times in ${label}`}
    >
      <Globe aria-hidden className="size-3.5 shrink-0" />
      <span className="hidden whitespace-nowrap xl:inline">{label}</span>
      <span className="hidden sm:inline-flex">
        <SegmentedControl
          label="Time zone"
          options={OPTIONS}
          selected={mode}
          onChange={choose}
        />
      </span>
      <button
        type="button"
        aria-label={`Times in ${label}. Switch to ${other.label}`}
        onClick={() => choose(other.value)}
        className="flex h-8 items-center rounded-md px-1 font-mono text-muted outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-signal sm:hidden"
      >
        {current.label}
      </button>
    </span>
  );
}
