import assert from 'node:assert/strict';

import { TRANSPORT_LIMITS } from '@gyblos/config';

export const lengths = [8, 32, 64, 96] as const;

export function pressureProfile(requested = '500', pacing?: string) {
  assert.ok(
    requested === '32' || requested === '500',
    'GYBLOS_LAB_PRESSURE_WIDTH must be 32 or 500',
  );
  assert.ok(
    pacing === undefined || (pacing === '1' && requested === '32'),
    'GYBLOS_LAB_PRESSURE_PACED=1 requires GYBLOS_LAB_PRESSURE_WIDTH=32',
  );
  const width = Number(requested);
  const ordinaryCount = 96;
  const intervalMs = pacing ? TRANSPORT_LIMITS.rateWindowMs / ordinaryCount : 0;
  const perWindow = width === 32 ? ordinaryCount : 1000;
  const count = pacing ? perWindow * 3 : perWindow;
  const requestsPerMinute =
    width === 32 ? TRANSPORT_LIMITS.paidRequestsPerWindow : count + 1;
  assert.ok(perWindow + (pacing ? 2 : 1) <= requestsPerMinute);
  const charged = (count / lengths.length) * (312 + 504 + 760 + 1016);
  const refund = 1_000_000 - charged - 1016;
  return {
    width,
    count,
    intervalMs,
    requestsPerMinute,
    charged,
    refund: String(refund),
    balance: BigInt(1_000_000 + refund),
  };
}

export function arrivalSummary(
  profile: ReturnType<typeof pressureProfile>,
  peak: number,
  starts: number[],
) {
  const { intervalMs, width, count } = profile;
  if (!intervalMs) {
    assert.equal(peak, width);
    return undefined;
  }
  assert.ok(Number.isSafeInteger(peak) && peak > 0 && peak <= width);
  assert.equal(starts.length, count);
  const waits = Array.from(
    starts,
    (actual, index) => actual - index * intervalMs,
  );
  assert.ok(
    waits.every((ms) => ms >= 0 && ms < intervalMs),
    'A request started outside its scheduled arrival interval',
  );
  return { intervalMs, delayMs: percentiles(waits) };
}

export function percentiles(samples: number[]) {
  assert.ok(
    samples.length &&
      samples.every((value) => Number.isFinite(value) && value >= 0),
  );
  samples.sort((a, b) => a - b);
  return [0.5, 0.95, 0.99, 1].map((p) =>
    Math.round(samples[Math.ceil(samples.length * p) - 1]!),
  );
}

export function terminalSummary(
  profile: ReturnType<typeof pressureProfile>,
  peak: number,
  backlog: number,
  terminal: number[],
) {
  assert.equal(terminal.length, profile.count);
  for (const value of [peak, backlog])
    assert.ok(
      Number.isSafeInteger(value) && value > 0 && value <= profile.width,
    );
  return { peak, backlog, terminal: percentiles(terminal) };
}
