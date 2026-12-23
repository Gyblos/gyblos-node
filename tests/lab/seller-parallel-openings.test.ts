import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  openingFundsRequirement,
  rpcOpeningFunds,
} from '@gyblos/payments-upto/batch-session';
import { BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { parallelChannels } from '../support/seller-parallel-channels';

const BUYERS = [0, 1];
const RACE_MS = 500;

void test('two openings at once with rent for one refuse the other and keep no channel place', async (t) => {
  const f = await parallelChannels(t);
  const { rig } = f;
  const { rpc } = rig.options;
  const feePayer = rig.vm.feePayer.address;
  rig.vm.setLamports(
    feePayer,
    await openingFundsRequirement(rpcOpeningFunds(rpc)),
  );
  const read = rpc.getBalance.bind(rpc);
  let readers = 0;
  t.mock.method(rpc, 'getBalance', (owner: typeof feePayer) => ({
    send: async () => {
      const balance = await read(owner).send();
      readers++;
      const start = performance.now();
      while (readers < BUYERS.length && performance.now() - start < RACE_MS)
        await new Promise((resolve) => setImmediate(resolve));
      return balance;
    },
  }));
  const balances = () =>
    Promise.all(
      BUYERS.map((buyer) => rig.vm.balance(rig.buyers[buyer]!.terms.buyer)),
    );
  const before = await balances();
  const outcomes = await Promise.allSettled(
    BUYERS.map(async (buyer) =>
      f.exchange(buyer, {
        method: BATCH_METHODS.OPEN,
        params: {
          terms: f.terms(buyer),
          quote: await f.offers[buyer]!.quote(1),
          payload: rig.buyers[buyer]!.payload,
        },
      }),
    ),
  );
  const after = await balances();
  const refused = outcomes.findIndex(({ status }) => status === 'rejected');
  assert.notEqual(refused, -1);
  assert.equal(outcomes[1 - refused]!.status, 'fulfilled');
  assert.equal(after[refused], before[refused]);
  assert.equal(await f.registry.permits('9'.repeat(64)), true);
  const outcome = outcomes[refused]!;
  assert.ok(outcome.status === 'rejected');
  assert.equal(outcome.reason.code, SESSION_CODES.FEE_PAYER_RENT);
});
