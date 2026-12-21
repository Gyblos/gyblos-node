import {
  DISPLAY,
  FIRST_SPEED_BOUND,
  LATENCY_BUCKETS_MS,
  LIVE,
  TIME_ZONE,
  UNITS,
} from './constants';
import type { LatencyBound } from './latency';

const LAST_BOUND_MS = LATENCY_BUCKETS_MS.at(-1) ?? 0;

const LOCALE = 'en-US';
const DECIMAL_BASE = 10n;
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

export function refreshAgeParts(elapsed: number) {
  const seconds = Math.max(0, Math.floor(elapsed / UNITS.msPerSecond));
  if (elapsed < LIVE.justNowMs) return null;
  if (seconds < SECONDS_PER_MINUTE) return { n: seconds, unit: 's' } as const;
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  if (minutes < MINUTES_PER_HOUR) return { n: minutes, unit: 'm' } as const;
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const days = Math.floor(elapsed / UNITS.msPerDay);
  return days
    ? ({ n: days, unit: 'd' } as const)
    : ({ n: hours, unit: 'h' } as const);
}

// A USDC amount's sign, whole dollars and fraction (at most `digits` digits, trailing zeros dropped).
function usdcParts(atomic: bigint, digits: number = UNITS.usdcDecimals) {
  const negative = atomic < 0n;
  const magnitude = negative ? -atomic : atomic;
  const base = DECIMAL_BASE ** BigInt(UNITS.usdcDecimals);
  const fraction = (magnitude % base)
    .toString()
    .padStart(UNITS.usdcDecimals, '0')
    .slice(0, digits)
    .replace(/0+$/, '');
  return {
    sign: negative ? '-' : '',
    whole: magnitude / base,
    decimals: fraction ? `.${fraction}` : '',
  };
}

export function usdc(
  atomic: bigint,
  digits: number = UNITS.usdcDecimals,
): string {
  const { sign, whole, decimals } = usdcParts(atomic, digits);
  return `${sign}$${whole.toLocaleString(LOCALE)}${decimals}`;
}

export function usdcFixed(atomic: bigint): string {
  const negative = atomic < 0n;
  const magnitude = negative ? -atomic : atomic;
  const base = DECIMAL_BASE ** BigInt(UNITS.usdcDecimals);
  const fraction = (magnitude % base)
    .toString()
    .padStart(UNITS.usdcDecimals, '0');
  return `${negative ? '-' : ''}${(magnitude / base).toLocaleString(LOCALE)}.${fraction}`;
}

// An exact USDC decimal string ("0.000032") from atomic units, for animated figures.
export function usdcDecimal(atomic: bigint): `${number}` {
  const { sign, whole, decimals } = usdcParts(atomic);
  return `${sign}${whole}${decimals}` as `${number}`;
}

// Price per million tokens, from atomic units per million tokens.
export function pricePerMtok(atomic: string): string {
  if (!/^\d+$/.test(atomic)) return '—';
  const value = BigInt(atomic);
  return value === 0n ? 'Free' : usdc(value);
}

export function short(
  value: string | null,
  head: number = DISPLAY.addressHead,
  tail: number = DISPLAY.addressTail,
): string {
  if (!value) return '—';
  return value.length <= head + tail + 1
    ? value
    : `${value.slice(0, head)}…${value.slice(-tail)}`;
}

const DAY: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
};
const ISO_DAY_LOCALE = 'en-CA';
const MINUTE: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
};
const OFFSET: Intl.DateTimeFormatOptions = { timeZoneName: 'shortOffset' };
const OFFSET_NAME = /^GMT([+\-\u2212])(\d+)(?::(\d+))?$/;

export interface ZoneFormat {
  zone: string;
  minute: (ms: number | null) => string;
  offset: (at: number) => string;
  zoned: (ms: number | null) => string;
  stamp: (ms: number | null) => string;
  day: (at: number) => string;
}

function formatters(zone: string) {
  return {
    zone,
    minute: new Intl.DateTimeFormat(LOCALE, { ...MINUTE, timeZone: zone }),
    offset: new Intl.DateTimeFormat(LOCALE, { ...OFFSET, timeZone: zone }),
    day: new Intl.DateTimeFormat(ISO_DAY_LOCALE, { ...DAY, timeZone: zone }),
  };
}

function offsetText(name: string) {
  const [, sign, hours, minutes] = OFFSET_NAME.exec(name) ?? [];
  if (!sign || (Number(hours) === 0 && !Number(minutes))) return TIME_ZONE.utc;
  const clock = Number(minutes)
    ? `${Number(hours)}:${minutes}`
    : String(Number(hours));
  return `${TIME_ZONE.utc}${sign === '+' ? '+' : '−'}${clock}`;
}

export function zoneFormat(requested: string): ZoneFormat {
  let built: ReturnType<typeof formatters>;
  try {
    built = formatters(requested);
  } catch {
    built = formatters(TIME_ZONE.utc);
  }
  const minute = (ms: number | null) => {
    if (!ms) return '—';
    const parts = Object.fromEntries(
      built.minute.formatToParts(ms).map((part) => [part.type, part.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  };
  const offset = (at: number) =>
    offsetText(
      built.offset
        .formatToParts(at)
        .find((part) => part.type === 'timeZoneName')?.value ?? '',
    );
  const zoned = (ms: number | null) =>
    ms ? `${minute(ms)} ${offset(ms)}` : '—';
  return {
    zone: built.zone,
    minute,
    offset,
    zoned,
    stamp: built.zone === TIME_ZONE.utc ? minute : zoned,
    day: (at) => built.day.format(at),
  };
}

export function percent(ratio: number): string {
  const value = ratio * UNITS.percent;
  const belowComplete =
    UNITS.percent - Number(DECIMAL_BASE) ** -DISPLAY.percentDigits;
  return `${(ratio < 1 ? Math.min(value, belowComplete) : value).toFixed(DISPLAY.percentDigits)}%`;
}

// A latency bucket bound: "< 500 ms", "< 2 s", "> 60 s" past the last bound; "—" without samples.
export function latencyMs(value: LatencyBound): string {
  if (value === null) return '—';
  if (value === 'above') return `> ${LAST_BOUND_MS / UNITS.msPerSecond} s`;
  return value < UNITS.msPerSecond
    ? `< ${value} ms`
    : `< ${value / UNITS.msPerSecond} s`;
}

export function perTokenText(value: number | null, lastMs: number): string {
  if (value === null) return `≥ ${lastMs / UNITS.msPerSecond} s`;
  return latencyMs(value);
}
// Engine speed as the lower bound of the median's bucket: "≥ 20 tok/s"; "< 1 tok/s" in the first
// bucket; "—" without samples.
export function tokensPerSecond(value: number | null): string {
  if (value === null) return '—';
  return value === 0
    ? `< ${FIRST_SPEED_BOUND} tok/s`
    : `≥ ${count(value)} tok/s`;
}

export function count(value: number): string {
  return value.toLocaleString(LOCALE);
}

export function settlementCount(value: number): string {
  return `${count(value)} settlement${value === 1 ? '' : 's'}`;
}
