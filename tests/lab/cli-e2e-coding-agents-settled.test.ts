import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AGENT_BENCH, agentBench } from '../support/coding-agents/bench';
import { scriptedEngine } from '../support/coding-agents/engine';
import {
  assertStepLog,
  logStep,
  skipped,
} from '../support/coding-agents/scenarios';
import { CODING_AGENTS } from '../support/coding-agents/tools';

const { pi } = CODING_AGENTS;
const STEPS = 8;

void test(
  'the money of a task that changes channel adds up, also after the last channel is settled',
  { skip: skipped(pi), timeout: AGENT_BENCH.caseMs },
  async () => {
    const bench = await agentBench(pi, {
      depositAtomic: 10_000n,
      engine: (stepsDone) =>
        scriptedEngine(
          { script: (step) => (step <= STEPS ? logStep(step) : undefined) },
          stepsDone,
        ),
    });
    try {
      const { buyer, seller, host } = bench;
      const run = await bench.run('1', 180_000);
      assert.ok(run.finished, run.output);
      assertStepLog(run, STEPS);
      assert.ok(host.chain.sent().length > 2, 'one channel only');
      const charged = await bench.money();
      await buyer.current().stop();
      const closed = await buyer.run([
        'buyer',
        'channels',
        'close',
        seller.role.nodeId.slice(0, 8),
        '--yes',
      ]);
      assert.equal(closed.code, 0, closed.stdout + closed.stderr);
      await buyer.start();
      assert.equal(await bench.money(), charged);
      assert.equal(await buyer.balance(), AGENT_BENCH.funded - charged);
    } finally {
      await bench.close();
    }
  },
);
