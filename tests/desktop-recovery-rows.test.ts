import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { RecoveryIntents } from '@gyblos/desktop/recovery-intents';
import { fundedRecoveryRows } from '@gyblos/desktop/recovery-rows';

const channelId = 'So11111111111111111111111111111111111111112';
const nodeId = '12'.repeat(32);

void test('the wallet SOL is read only when there is a deposit to recover', async () => {
  let reads = 0;
  const rows = (
    listed: ReadonlySet<string> | null,
    intents: RecoveryIntents = {},
  ) =>
    fundedRecoveryRows(
      {
        channels: [
          {
            channelId,
            seller: '11111111111111111111111111111111',
            sellerNodeId: nodeId,
            depositAtomic: '1000000',
            spentAtomic: '250000',
            open: true,
            graceSeconds: 3600,
          },
        ],
        intents,
        listed,
      },
      async () => {
        reads += 1;
        return '4000';
      },
    );
  assert.deepEqual(await rows(new Set([nodeId])), []);
  assert.deepEqual(await rows(null), []);
  const done = await rows(null, { [channelId]: { startedAt: 1, done: true } });
  assert.equal(done.length, 1);
  assert.equal(reads, 0);
  assert.equal((await rows(new Set()))[0]?.solLamports, '4000');
  assert.equal(reads, 1);
});
