import { createHash } from 'node:crypto';

import { HTTP_STATUS, UNITS } from '@gyblos/config';

import { GATEWAY_CODES, GATEWAY_LIMITS as limits } from './gateway/constants';

type Rate = { burst: number; perMinute: number };
function bucket(rate: Rate) {
  let tokens = rate.burst;
  let last = performance.now();
  return () => {
    const now = performance.now();
    tokens = Math.min(
      rate.burst,
      tokens +
        ((now - last) * rate.perMinute) /
          (limits.secondsPerMinute * UNITS.millisecondsPerSecond),
    );
    last = now;
    if (tokens < 1)
      return Math.ceil(
        ((1 - tokens) * limits.secondsPerMinute) / rate.perMinute,
      );
    tokens--;
    return 0;
  };
}

function identityTable<T>(
  capacity: number,
  protectedUntil: (entry: T) => number = () => 0,
) {
  const entries = new Map<string, { expires: number; value: T }>();
  function get(id: string) {
    const entry = entries.get(id);
    if (!entry) return undefined;
    entries.delete(id);
    if (
      Math.max(entry.expires, protectedUntil(entry.value)) <= performance.now()
    )
      return undefined;
    entry.expires = performance.now() + limits.idleMs;
    entries.set(id, entry);
    return entry.value;
  }
  function obtain(id: string, create: () => T) {
    const existing = get(id);
    if (existing !== undefined) return existing;
    if (entries.size >= capacity) {
      for (const [key, entry] of entries) {
        if (protectedUntil(entry.value) <= performance.now()) {
          entries.delete(key);
          break;
        }
      }
      if (entries.size >= capacity) return undefined;
    }
    const value = create();
    entries.set(id, { value, expires: performance.now() + limits.idleMs });
    return value;
  }
  function expire() {
    const now = performance.now();
    for (const [id, entry] of entries) {
      if (entry.expires > now) break;
      if (protectedUntil(entry.value) <= now) entries.delete(id);
    }
  }
  return { get, obtain, expire, remove: (id: string) => entries.delete(id) };
}

function addressRates() {
  return {
    unverified: bucket(limits.unauthenticated),
    verified: bucket(limits.authenticated),
    failures: new Array<number>(),
    lockedUntil: 0,
  };
}

function increment(counts: Map<string, number>, id: string) {
  counts.set(id, (counts.get(id) ?? 0) + 1);
  return () => {
    const next = (counts.get(id) ?? 1) - 1;
    if (next) counts.set(id, next);
    else counts.delete(id);
  };
}

function bodyBudget() {
  let reserved = 0;
  function reserveBody(bytes: number) {
    if (reserved + bytes > limits.bodyBytes) return undefined;
    reserved += bytes;
    return () => {
      reserved -= bytes;
    };
  }
  return reserveBody;
}

export function gatewayLimits() {
  const addresses = identityTable<ReturnType<typeof addressRates>>(
    limits.addressEntries,
    (entry) => entry.lockedUntil,
  );
  const keys = identityTable<ReturnType<typeof bucket>>(limits.keyEntries);
  const unidentified = addressRates();
  const addressInflight = new Map<string, number>();
  const keyInflight = new Map<string, number>();
  let admitted = 0;
  function address(id: string | undefined) {
    const rates = id ? addresses.obtain(id, addressRates) : unidentified;
    if (!rates) return { retry: 1 };
    const identity = id ?? '';
    const locked = rates.lockedUntil - performance.now();
    if (
      locked > 0 ||
      (addressInflight.get(identity) ?? 0) >= limits.addressInflight
    )
      return {
        retry: Math.max(1, Math.ceil(locked / UNITS.millisecondsPerSecond)),
      };
    const release = increment(addressInflight, identity);
    return { release, rates, identity };
  }
  function admission(digest: string) {
    if ((keyInflight.get(digest) ?? 0) >= limits.keyInflight)
      return GATEWAY_CODES.CONCURRENCY_LIMITED;
    if (admitted >= limits.edgeInflight) return GATEWAY_CODES.BUSY;
    const release = increment(keyInflight, digest);
    admitted++;
    return () => {
      release();
      admitted--;
    };
  }
  function authenticate(id: string, digest: string, status: number) {
    if (status !== HTTP_STATUS.unauthorized) {
      keys.obtain(digest, () => bucket(limits.key));
      return;
    }
    keys.remove(digest);
    if (!id) return;
    const rates = addresses.obtain(id, addressRates);
    if (!rates) return;
    const now = performance.now();
    rates.failures = rates.failures.filter(
      (time) => time > now - limits.failureWindowMs,
    );
    rates.failures.push(now);
    if (rates.failures.length >= limits.failures) {
      rates.lockedUntil = now + limits.lockMs;
      rates.failures = [];
    }
  }
  function startExpiry() {
    const timer = setInterval(
      () => {
        addresses.expire();
        keys.expire();
      },
      Math.min(limits.idleMs, UNITS.millisecondsPerSecond),
    );
    return () => clearInterval(timer);
  }
  return {
    address,
    admission,
    authenticate,
    keyRate: keys.get,
    startExpiry,
    reserveBody: bodyBudget(),
  };
}
export const gatewayDigest = (key: string) =>
  createHash('sha256').update(key).digest('hex');
