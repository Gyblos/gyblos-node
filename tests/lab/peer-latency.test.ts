import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { withHome } from '../support/cut-process';
import { NATIVE_TEST_OPTIONS } from '../support/native-runtime';
import {
  channelSample,
  echoSample,
  type Protocol,
} from '../support/peer-latency';

const rounds = Number(process.env.GYBLOS_PEER_LATENCY_ROUNDS ?? 1);
const protocols = ['iroh', 'https'] as const;
function distribution(values: number[]) {
  values.sort((a, b) => a - b);
  const quantile = (q: number) =>
    Number(values[Math.ceil(values.length * q) - 1]!.toFixed(3));
  return { samples: values.length, p50: quantile(0.5), p95: quantile(0.95) };
}
type Series = Record<string, number[]>;
async function compare(
  t: TestContext,
  sample: (home: string, protocol: Protocol) => Promise<Series>,
) {
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && rounds <= 200);
  const stats = new Map<string, number[]>();
  for (let round = 0; round < rounds; round++) {
    const order = round % 2 ? [...protocols].reverse() : protocols;
    for (const protocol of order) {
      await withHome(async (home) => {
        const measurements = await sample(home, protocol);
        for (const [phase, values] of Object.entries(measurements)) {
          const name = protocol + '.' + phase;
          const stored = stats.get(name) ?? [];
          stored.push(...values);
          stats.set(name, stored);
        }
      });
    }
  }
  for (const [metric, values] of stats) {
    t.diagnostic(
      JSON.stringify({ metric, unit: 'ms', ...distribution(values) }),
    );
  }
}

void test(
  'HTTP/2 and Iroh loopback echo identical bytes over fresh and reused direct streams',
  NATIVE_TEST_OPTIONS,
  async (t) => compare(t, echoSample),
);
void test(
  'HTTP/2 and Iroh loopback stream identical paid answers over one LiteSVM deposit',
  NATIVE_TEST_OPTIONS,
  async (t) => compare(t, channelSample),
);
