import assert from 'node:assert/strict';

import { TRANSPORT_LIMITS } from '@gyblos/config';

export const lengths = [8, 32, 64, 96] as const;

export function pressureProfile(requested = '500') {
  assert.ok(
    requested === '32' || requested === '500',
    'GYBLOS_LAB_PRESSURE_WIDTH must be 32 or 500',
  );
  const width = Number(requested);
  const count = width === 32 ? 96 : 1000;
  const requestsPerMinute =
    width === 32 ? TRANSPORT_LIMITS.paidRequestsPerWindow : count + 1;
  assert.ok(count + 1 <= requestsPerMinute);
  const charged = (count / lengths.length) * (312 + 504 + 760 + 1016);
  const refund = 1_000_000 - charged - 1016;
  return {
    width,
    count,
    requestsPerMinute,
    charged,
    refund: String(refund),
    balance: BigInt(1_000_000 + refund),
  };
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
