import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SESSION_STATES } from '@gyblos/protocol/payment-session';

import { cliE2eSendSignal } from '../support/cli-e2e-clock';
import { CLI_E2E } from '../support/cli-e2e-constants';
import { sellerChoice, sellerRow } from '../support/cli-e2e-cut-answer';
import { paidReply } from '../support/cli-e2e-seller-failures';
import { inspector, slowChain, usable } from '../support/cli-e2e-slow-opening';
import { cliE2eUntil } from '../support/cli-e2e-wait';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

async function endedWhileOpening(
  { host, first, buyer, deposits }: Awaited<ReturnType<typeof slowChain>>,
  signal: NodeJS.Signals,
) {
  const sending = cliE2eSendSignal();
  host.chain.beforeSend(async () => sending.arrive());
  await buyer.prepare(sellerChoice(first));
  await sending.arrived;
  await buyer.current().stop(signal);
  assert.equal(deposits(), 0);
  const left = await sellerRow(buyer, first);
  await cliE2eUntil(
    async () => deposits() === 1 || undefined,
    () => undefined,
    'the deposit landed',
  );
  await buyer.start();
  return left;
}

for (const [ended, signal] of [
  ['closed', 'SIGINT'],
  ['killed', 'SIGKILL'],
] as const)
  void test(
    `a buyer ${ended} while its channel opens can ask every seller as soon as it starts again`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const rig = await slowChain();
      const { host, first, second, buyer, deposits } = rig;
      try {
        const left = await endedWhileOpening(rig, signal);
        assert.equal(left?.uncertain, signal === 'SIGKILL');
        assert.equal(left.stored?.openingPending, true);
        const inspect = await inspector(buyer);
        for (const seller of [first, second]) usable(await inspect(seller));
        const replies = await Promise.all(
          [first, second].map((seller) =>
            buyer.ask('synthetic question', sellerChoice(seller)),
          ),
        );
        for (const reply of replies)
          assert.equal(reply.execution, 'paid', paidReply(buyer, reply));
        assert.equal(deposits(), 2);
        const pool = await buyer.pool();
        assert.equal(pool.length, 2);
        for (const row of pool) {
          assert.equal(row.uncertain, false);
          assert.equal(row.stored?.snapshot.state, SESSION_STATES.OPEN);
          assert.equal(row.stored.openingPending, undefined);
        }
        assert.deepEqual(host.chain.errors(), []);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
