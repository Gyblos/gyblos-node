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
const TIMED_READS = 0;
const READS_AFTER_ANSWER = 1;
const REFRESH_READS = 3;
const FIRST_REFRESH_EXTRA_READS = 3;
const HUMAN_PACE_MS = 1_100;
const QUIET_MS = 500;
const QUIET_CAP_MS = 5_000;
const TIMED_PREFIX = 'timed ';

const readsIn = (lines: readonly string[], timed: boolean) =>
  lines
    .filter((line) => line.startsWith(TIMED_PREFIX) === timed)
    .flatMap((line) => line.slice(line.indexOf(' ') + 1).split(','));

void test(
  'warm paid asks on an open channel stay within the chain read budget',
  { timeout: CLI_E2E.caseMs * 4 },
  async () => {
    const host = await cliE2eHost();
    try {
      const answer = contractCompletion('ok');
      const dispatch = { reached: false };
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        CLI_E2E.sellerLamports,
        (response) => {
          dispatch.reached = true;
          answer(response);
        },
      );
      const buyer = await host.buyer([seller], (config) => {
        config.request.maxAtomic = ONE_USDC;
        config.session = { ...config.session!, depositAtomic: ONE_USDC };
      });
      const buyerLines = async () =>
        (await buyer.chainLog()).split('\n').filter((line) => line !== '');
      const settledBuyerLines = async () => {
        const deadline = Date.now() + QUIET_CAP_MS;
        let last = await buyerLines();
        let quietSince = Date.now();
        while (Date.now() - quietSince < QUIET_MS && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const now = await buyerLines();
          if (now.length !== last.length) {
            last = now;
            quietSince = Date.now();
          }
        }
        return last;
      };
      await buyer.start();
      const windowFrom = Date.now();
      await buyer.ask('research first ask, new channel');
      for (let index = 1; index <= WARMUP_ASKS; index += 1)
        await buyer.ask(`research warmup ask ${index}`);
      const rows: { index: number; timed: string[]; untimed: string[] }[] = [];
      for (let index = 1; index <= WARM_ASKS; index += 1) {
        const pause =
          index === WARM_ASKS ? BATCH_SESSION_DEFAULTS.pollMs : HUMAN_PACE_MS;
        await new Promise((resolve) => setTimeout(resolve, pause));
        dispatch.reached = false;
        const from = (await buyerLines()).length;
        const reply = await buyer.ask(`research warm ask ${index}`);
        const lines = (await settledBuyerLines()).slice(from);
        assert.equal(reply.execution, 'paid');
        assert.ok(
          dispatch.reached,
          `warm ask ${index} never reached the engine`,
        );
        rows.push({
          index,
          timed: readsIn(lines, true),
          untimed: readsIn(lines, false),
        });
      }
      const refreshes = Math.floor(
        (Date.now() - windowFrom) / BATCH_SESSION_DEFAULTS.pollMs,
      );
      console.log(`WARM_RPC_BUDGET ${JSON.stringify({ refreshes, rows })}`);
      for (const row of rows)
        assert.ok(
          row.timed.length <= TIMED_READS,
          `warm ask ${row.index} waited on ${row.timed.length} chain reads, budget ${TIMED_READS}: ${row.timed.join(',')}`,
        );
      const last = rows.at(-1)!;
      assert.ok(
        last.untimed.length > READS_AFTER_ANSWER,
        `warm ask ${last.index} came after ${BATCH_SESSION_DEFAULTS.pollMs} ms but no background refresh ran: ${last.untimed.join(',')}`,
      );
      const untimed = rows.reduce((sum, row) => sum + row.untimed.length, 0);
      const budget =
        WARM_ASKS * READS_AFTER_ANSWER +
        refreshes * REFRESH_READS +
        FIRST_REFRESH_EXTRA_READS;
      assert.ok(
        untimed <= budget,
        `the buyer made ${untimed} chain reads outside its requests, budget ${budget} (${WARM_ASKS} after-answer reads and ${refreshes} background refreshes, the first one after the opening with its scan and proof)`,
      );
    } finally {
      await host.close();
    }
  },
);
