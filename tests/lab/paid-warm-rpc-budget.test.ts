import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';

import { CLI_E2E } from '../support/cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { contractCompletion } from '../support/fake-openai';

const ONE_USDC = '1000000';
const WARMUP_ASKS = 1;
const WARM_ASKS = 3;
const READS_BEFORE_ANSWER = 0;
const READS_AFTER_ANSWER = 1;
const HUMAN_PACE_MS = 1_100;
const QUIET_MS = 500;
const QUIET_CAP_MS = 5_000;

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
      const answer = contractCompletion('ok');
      const dispatch: { calls?: Map<string, number> } = {};
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        CLI_E2E.sellerLamports,
        (response) => {
          dispatch.calls ??= host.chain.calls();
          answer(response);
        },
      );
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = ONE_USDC;
        config.session = { ...config.session!, depositAtomic: ONE_USDC };
      });
      const buyerReads = async () =>
        (await buyer.chainLog()).split('\n').filter((line) => line !== '')
          .length;
      const settledBuyerReads = async () => {
        const deadline = Date.now() + QUIET_CAP_MS;
        let last = await buyerReads();
        let quietSince = Date.now();
        while (Date.now() - quietSince < QUIET_MS && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const now = await buyerReads();
          if (now !== last) {
            last = now;
            quietSince = Date.now();
          }
        }
        return last;
      };
      await buyer.start();
      await buyer.ask('research first ask, new channel');
      for (let index = 1; index <= WARMUP_ASKS; index += 1)
        await buyer.ask(`research warmup ask ${index}`);
      const rows: {
        index: number;
        before: Record<string, number>;
        after: Record<string, number>;
        buyerAfter: number;
      }[] = [];
      for (let index = 1; index <= WARM_ASKS; index += 1) {
        const pause =
          index === WARM_ASKS ? BATCH_SESSION_DEFAULTS.pollMs : HUMAN_PACE_MS;
        await new Promise((resolve) => setTimeout(resolve, pause));
        delete dispatch.calls;
        const start = host.chain.calls();
        const buyerStart = await buyerReads();
        const reply = await buyer.ask(`research warm ask ${index}`);
        const end = host.chain.calls();
        const buyerAfter = (await settledBuyerReads()) - buyerStart;
        assert.equal(reply.execution, 'paid');
        assert.ok(dispatch.calls, `warm ask ${index} never reached the engine`);
        rows.push({
          index,
          before: diff(dispatch.calls, start),
          after: diff(end, dispatch.calls),
          buyerAfter,
        });
      }
      console.log(`WARM_RPC_BUDGET ${JSON.stringify(rows)}`);
      for (const row of rows) {
        assert.ok(
          total(row.before) <= READS_BEFORE_ANSWER,
          `warm ask ${row.index} made ${total(row.before)} chain reads before the answer, budget ${READS_BEFORE_ANSWER}: ${JSON.stringify(row.before)}`,
        );
        assert.ok(
          total(row.after) <= READS_AFTER_ANSWER,
          `warm ask ${row.index} made ${total(row.after)} chain reads after the answer started, budget ${READS_AFTER_ANSWER}: ${JSON.stringify(row.after)}`,
        );
        assert.ok(
          row.buyerAfter <= READS_AFTER_ANSWER,
          `warm ask ${row.index}: the buyer made ${row.buyerAfter} chain reads by the time its reads settled after the answer, budget ${READS_AFTER_ANSWER}`,
        );
      }
    } finally {
      await host.close();
    }
  },
);
