import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AGENT_BENCH, agentBench } from '../support/coding-agents/bench';
import { logStep, skipped } from '../support/coding-agents/scenarios';
import { CODING_AGENTS } from '../support/coding-agents/tools';

const { pi } = CODING_AGENTS;

void test(
  'the money of a task still adds up after its channel is settled',
  { skip: skipped(pi), timeout: AGENT_BENCH.caseMs },
  async () => {
    const bench = await agentBench(pi, {
      script: (step) => (step === 1 ? logStep(step) : undefined),
    });
    try {
      assert.ok((await bench.run('1', 60_000)).finished);
      const { buyer, seller } = bench;
      const open = await bench.money();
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
      assert.equal(await bench.money(), open);
    } finally {
      await bench.close();
    }
  },
);
