import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { requotedPaidAttempt } from '@gyblos/buyer/paid-attempt';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';

import { batchDeferred } from './support/batch-deferred';
import { multisellerLoopback } from './support/multiseller-session';

const DEPOSIT = 20_000;
const SELLERS = 4;

void test('two questions that choose the same idle deposit at the same moment are both answered', async (t) => {
  const sent = (name: string) =>
    f.rigs.flatMap((rig) => rig.calls).filter((call) => call === name).length;
  const f = await multisellerLoopback(
    null,
    String(DEPOSIT),
    undefined,
    {
      buyerNodeId: '12'.repeat(32),
      sellers: ['34', '56', '78', '9a'].map((byte) => byte.repeat(32)),
    },
    async () =>
      String(DEPOSIT * (SELLERS / 2 - sent('deposit') + sent('refund'))),
  );
  t.after(f.close);
  const [idle, other, third, fourth] = f.offers;
  assert.ok(idle && other && third && fourth);
  const chosen = batchDeferred<void>();
  let releasing = false;
  const buyer = createBuyerSessionPool({
    ...f.options,
    pool: async () => {
      const pool = await f.options.pool();
      return {
        ...pool,
        budget: async () => {
          if (releasing) {
            releasing = false;
            asked.push(ask(fourth, 40));
            await chosen.promise;
          }
          return pool.budget();
        },
      };
    },
  });
  t.after(buyer.close);
  const ask = (offer: typeof idle, first: number) => {
    let quotes = first;
    const winner = async () => {
      const quote = await offer.quote(quotes++);
      return { nodeId: quote.offer.nodeId, quote };
    };
    return winner().then((won) =>
      requotedPaidAttempt(
        ({ quote }) => buyer.execute(quote, offer.input, t.signal),
        won,
        winner,
      ),
    );
  };
  await ask(idle, 1);
  await ask(other, 10);
  const { observe } = f.a.sellerOptions;
  let observed = 0;
  f.a.sellerOptions.observe = async (id) => {
    if (++observed === 2) {
      chosen.resolve();
      await delay(300);
    }
    return observe(id);
  };
  releasing = true;
  const asked = [ask(third, 20)];
  await asked[0];
  const answers = await Promise.all(asked);
  assert.deepEqual(
    answers.map((answer) => answer.value.text),
    ['ok!', 'ok!'],
  );
  assert.deepEqual([sent('deposit'), sent('refund')], [SELLERS, SELLERS / 2]);
});
