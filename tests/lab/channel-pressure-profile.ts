import assert from 'node:assert/strict';

export const lengths = [8, 32, 64, 96] as const;

export function pressureProfile() {
  const width = 500;
  const count = width * 2;
  return {
    width,
    count,
    requestsPerMinute: count + 1,
    charged: 648000,
    refund: '350984',
    balance: 1350984n,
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
  return { peak, backlog, terminal: percentiles(terminal) };
}
