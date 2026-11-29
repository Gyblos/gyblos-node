import { TIME_ZONE, type TimeZoneMode } from './constants';
import type { ZoneFormat } from './format';

export interface TimeZonePreference {
  mode: TimeZoneMode;
  local: string | null;
}

const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+\-/]*$/;
const DEFAULT: TimeZonePreference = {
  mode: TIME_ZONE.modes.LOCAL,
  local: null,
};

function resolvedZone(value: string): string | null {
  if (value.length > TIME_ZONE.maxLength || !ZONE_NAME.test(value)) return null;
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export function zoneName(value: string): string | null {
  const resolved = resolvedZone(value);
  if (!resolved) return null;
  return resolved.toLowerCase() === value.toLowerCase() ? resolved : value;
}

export function needsZoneSync(
  preference: TimeZonePreference,
  detected: string | null,
): boolean {
  if (preference.mode !== TIME_ZONE.modes.LOCAL || !detected) return false;
  const browser = resolvedZone(detected);
  if (!browser) return false;
  return !preference.local || resolvedZone(preference.local) !== browser;
}

export function parseTimeZone(value: unknown): TimeZonePreference {
  if (typeof value !== 'string' || value.length > TIME_ZONE.maxLength * 2)
    return DEFAULT;
  const split = value.indexOf(TIME_ZONE.separator);
  const mode = split < 0 ? value : value.slice(0, split);
  if (mode === TIME_ZONE.modes.UTC) return { mode, local: null };
  if (mode !== TIME_ZONE.modes.LOCAL || split < 0) return DEFAULT;
  return { mode, local: zoneName(value.slice(split + 1)) };
}

export const serializeTimeZone = (mode: TimeZoneMode, local: string) =>
  mode === TIME_ZONE.modes.UTC ? mode : `${mode}${TIME_ZONE.separator}${local}`;

export const effectiveMode = (preference: TimeZonePreference): TimeZoneMode =>
  preference.local ? preference.mode : TIME_ZONE.modes.UTC;

export const effectiveZone = (preference: TimeZonePreference): string =>
  preference.mode === TIME_ZONE.modes.UTC || !preference.local
    ? TIME_ZONE.utc
    : preference.local;

export const zoneLabel = (format: ZoneFormat, at: number): string =>
  format.zone === TIME_ZONE.utc
    ? format.zone
    : `${format.zone} · ${format.offset(at)}`;

export const switchLabel = (current: string, other: string, label: string) =>
  `${current} — times in ${label}. Switch to ${other}`;
