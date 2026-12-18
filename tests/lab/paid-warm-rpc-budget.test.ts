import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';

const ONE_USDC = '1000000';
const WARMUP_ASKS = 1;
const WARM_ASKS = 3;
const WARM_CHAIN_READ_BUDGET = 12;
const OBSERVATIONS_PER_ASK = 3;
const HUMAN_PACE_MS = 1_100;

const diff = (after: Map<string, number>, before: Map<string, number>) => {
  const out: Record<string, number> = {};
  for (const [method, count] of after) {
    const delta = count - (before.get(method) ?? 0);
    if (delta > 0) out[method] = delta;
  }
  return out;
};

const total = (calls: Record<string, number>) =>
  Object.values(calls).reduce((sum, count) => sum + count, 0);

void test(
  'warm paid asks on an open channel stay within the chain read budget',
  { timeout: CLI_E2E.caseMs * 4 },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller(CLI_E2E_OFFERS.PAID, CLI_E2E_PRICES.LOW);
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = ONE_USDC;
        config.session = { ...config.session!, depositAtomic: ONE_USDC };
      });
      await buyer.start();
      await buyer.ask('research first ask, new channel');
      for (let index = 1; index <= WARMUP_ASKS; index += 1)
        await buyer.ask(`research warmup ask ${index}`);
      const rows: Record<string, unknown>[] = [];
      for (let index = 1; index <= WARM_ASKS; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, HUMAN_PACE_MS));
        const before = host.chain.calls();
        const reply = await buyer.ask(`research warm ask ${index}`);
        const rpc = diff(host.chain.calls(), before);
        rows.push({
          index,
          execution: reply.execution,
          rpc,
          total: total(rpc),
        });
        assert.equal(reply.execution, 'paid');
      }
      console.log(`WARM_RPC_BUDGET ${JSON.stringify(rows)}`);
      for (const row of rows)
        assert.equal(
          (row.rpc as Record<string, number>).getGenesisHash ?? 0,
          OBSERVATIONS_PER_ASK,
        );
      for (const row of rows)
        assert.ok(
          (row.total as number) <= WARM_CHAIN_READ_BUDGET,
          `warm ask ${row.index} made ${row.total} chain reads, budget ${WARM_CHAIN_READ_BUDGET}: ${JSON.stringify(row.rpc)}`,
        );
    } finally {
      await host.close();
    }
  },
);
