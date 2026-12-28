import assert from 'node:assert/strict';
import { test } from 'node:test';

import { requestCloseInstruction } from 'x402-upto-metered';

import {
  finalizedRequestCharge,
  inspectBatchSession,
  recoverBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { activityRig, GRACE_SECONDS } from '../support/channel-activity';

const LISTED = 330;
const DEEP = 1_010;
const SLOTS_TO_WAIT = 12;
const DAY_SECONDS = 86_400;

type Activity = Awaited<ReturnType<typeof activityRig>>;

const disturbances: {
  name: string;
  before?: (rig: Activity) => Promise<unknown>;
  after?: (rig: Activity) => Promise<unknown>;
}[] = [
  { name: 'nothing else happens' },
  {
    name: 'the vault receives tokens before the close',
    before: (rig) => rig.activity.donate(1n),
  },
  {
    name: 'the vault receives tokens twice before the close',
    before: async (rig) => {
      await rig.activity.donate(1n);
      await rig.activity.donate(41n);
    },
  },
  {
    name: 'the vault receives tokens after the close',
    after: (rig) => rig.activity.tokensToEscrow(),
  },
  {
    name: `${LISTED} transactions name it before the close`,
    before: (rig) => rig.activity.mention(LISTED),
  },
  {
    name: `${LISTED} transactions name it after the close`,
    after: (rig) => rig.activity.mention(LISTED),
  },
  {
    name: `${DEEP} transactions name it after tokens and the close`,
    before: (rig) => rig.activity.donate(1n),
    after: (rig) => rig.activity.mention(DEEP),
  },
  {
    name: `${DEEP} transactions name it after tokens arrive`,
    before: async (rig) => {
      await rig.activity.donate(1n);
      await rig.activity.mention(DEEP);
    },
  },
];

for (const { name, before, after } of disturbances)
  for (const deleted of [false, true])
    void test(`both sides record the same amounts when ${name}${deleted ? ' and the account is gone' : ''}`, async (t) => {
      const rig = await activityRig(t);
      await rig.serve(1);
      await before?.(rig);
      if (deleted) rig.vm.expire();
      const held = await rig.vm.balance(rig.terms.buyer);
      const collected = await rig.seller.close();
      assert.equal(await rig.vm.balance(rig.terms.buyer), held + 960n);
      await after?.(rig);
      const account = await rig.vm.accountInfo(rig.channelId, rig.vm.network);
      assert.equal(account === null, deleted);
      rig.advance(DAY_SECONDS);
      const recorded = await rig.withdraw(1);
      for (const settled of [collected, recorded]) {
        assert.equal(settled?.chargedAtomic, '40');
        assert.equal(settled.refundedAtomic, '960');
      }
      assert.equal(await rig.vm.balance(rig.terms.payTo), 38n);
      assert.equal(rig.seller.snapshot().state, SESSION_STATES.CLOSED);
    });

async function closedByBuyer(
  t: Parameters<typeof activityRig>[0],
  { serve = true } = {},
) {
  const rig = await activityRig(t);
  if (serve) await rig.serve(1);
  rig.vm.expire();
  await rig.vm.send([requestCloseInstruction(rig.vm.payer, rig.channelId)]);
  rig.advance(GRACE_SECONDS + 10);
  await rig.vm.send([rig.activity.seal(), await rig.activity.distribute()]);
  assert.equal(await rig.vm.accountInfo(rig.channelId, rig.vm.network), null);
  return rig;
}

const wait = (rig: Activity) => {
  for (let index = 0; index < SLOTS_TO_WAIT; index++) rig.vm.expire();
};

const journal = (rig: Activity, side: 'buyer' | 'seller') =>
  inspectBatchSession(rig.paths[side]);

void test('both sides read an uncollected close from its transaction once the account is gone', async (t) => {
  const rig = await closedByBuyer(t);
  await rig.activity.mention(LISTED);
  assert.equal((await rig.poll(20))?.settled.chargedAtomic, '0');
  const recorded = await rig.withdraw(1);
  assert.equal(recorded?.chargedAtomic, '0');
  assert.equal(recorded.refundedAtomic, '1000');
});

void test('a close that no history shows is accepted only after the account stays gone', async (t) => {
  const rig = await closedByBuyer(t);
  rig.chain.missingTransactions(true);
  const failed = { code: SESSION_CODES.UNAVAILABLE };
  await assert.rejects(rig.withdraw(1), failed);
  assert.equal(await rig.poll(1), undefined);
  for (const side of ['buyer', 'seller'] as const)
    assert.notEqual(
      (await journal(rig, side))?.snapshot.state,
      SESSION_STATES.CLOSED,
    );
  wait(rig);
  const recorded = await rig.withdraw(1);
  assert.equal(recorded?.chargedAtomic, '40');
  assert.equal(recorded.refundedAtomic, null);
  assert.equal(recorded.transaction, null);
  const collected = await rig.poll(1);
  assert.equal(collected?.settled.chargedAtomic, '0');
  assert.equal(collected.settled.refundedAtomic, null);
  const seller = await journal(rig, 'seller');
  assert.equal(seller?.snapshot.state, SESSION_STATES.CLOSED);
  const charge = await finalizedRequestCharge(
    rig.paths.buyer,
    'http://127.0.0.1:9',
    {
      channelId: rig.channelId,
      sellerNodeId: rig.terms.sellerNodeId,
      requestId: '1'.padStart(32, '0'),
      baseAtomic: '0',
    },
    {
      version: BUYER_API.VERSION,
      policyId: 'test',
      model: 'test',
      maxTokens: 1,
      maxAtomic: '200',
      network: rig.terms.network,
      mint: rig.terms.mint,
      payer: rig.terms.buyer,
    },
    t.signal,
  );
  assert.equal(charge?.chargeAtomic, '40');
});

function missingAccount(t: Parameters<typeof activityRig>[0], rig: Activity) {
  const { getAccountInfo } = rig.chain.rpc;
  let missing = false;
  t.mock.method(rig.chain.rpc, 'getAccountInfo', (...args: unknown[]) =>
    missing && args[0] === rig.channelId
      ? {
          send: async () => ({
            value: null,
            context: { slot: rig.vm.slot() },
          }),
        }
      : Reflect.apply(getAccountInfo, rig.chain.rpc, args),
  );
  return async <T>(read: () => Promise<T>) => {
    missing = true;
    try {
      return await read();
    } finally {
      missing = false;
    }
  };
}

void test('an account that reads as missing twice, and as open in between, does not close the seller', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  const missing = missingAccount(t, rig);
  wait(rig);
  assert.equal(await missing(() => rig.poll(1)), undefined);
  wait(rig);
  assert.equal(await rig.poll(1), undefined);
  assert.equal(await missing(() => rig.poll(1)), undefined);
  assert.notEqual(
    (await journal(rig, 'seller'))?.snapshot.state,
    SESSION_STATES.CLOSED,
  );
  rig.advance(DAY_SECONDS);
  assert.equal((await rig.poll(20))?.settled.chargedAtomic, '40');
  assert.equal(await rig.vm.balance(rig.terms.payTo), 38n);
});

for (const read of ['status', 'unchanged'] as const)
  void test(`an account that reads as missing twice does not close the buyer when ${read} saw it open in between`, async (t) => {
    const rig = await activityRig(t);
    const missing = missingAccount(t, rig);
    wait(rig);
    const refused = { code: SESSION_CODES.UNVERIFIED };
    await assert.rejects(missing(rig.status), refused);
    wait(rig);
    assert.ok(await rig[read]());
    await assert.rejects(missing(rig.status), refused);
    assert.equal(await rig.status(), SESSION_STATES.OPEN);
  });

void test('a close behind a long history is found although the account once read as missing', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  const missing = missingAccount(t, rig);
  await rig.activity.mention(DEEP);
  wait(rig);
  assert.equal(await missing(rig.observed), undefined);
  assert.equal(await rig.observed(), undefined);
  const collected = await rig.seller.close();
  const recorded = await rig.withdraw(1);
  for (const settled of [collected, recorded]) {
    assert.equal(settled?.chargedAtomic, '40');
    assert.equal(settled.refundedAtomic, '960');
  }
});

for (const { name, value, slot, ...failure } of [
  {
    name: 'an account read from an older slot',
    value: null,
    slot: 1n,
    code: SESSION_CODES.UNVERIFIED,
  },
  { name: 'a failed account read', message: 'Synthetic read lost' },
])
  void test(`${name} never counts as a close`, async (t) => {
    const rig = await activityRig(t);
    await rig.serve(1);
    const { getAccountInfo } = rig.chain.rpc;
    t.mock.method(rig.chain.rpc, 'getAccountInfo', (...args: unknown[]) => {
      if (args[0] !== rig.channelId)
        return Reflect.apply(getAccountInfo, rig.chain.rpc, args);
      return {
        send: async () => {
          if (slot === undefined) throw new Error('Synthetic read lost');
          return { value, context: { slot } };
        },
      };
    });
    for (let index = 0; index < 3; index++) {
      wait(rig);
      await assert.rejects(rig.observed(), failure);
      assert.equal(await rig.poll(1), undefined);
    }
    for (const side of ['buyer', 'seller'] as const)
      assert.equal((await journal(rig, side))?.settled, undefined);
  });

void test('a channel never seen open is not recorded as closed', async (t) => {
  const rig = await closedByBuyer(t, { serve: false });
  rig.chain.missingTransactions(true);
  for (let index = 0; index < 3; index++) {
    wait(rig);
    await rig.observed().catch(() => undefined);
  }
  assert.equal(await rig.observed().catch(() => undefined), undefined);
  const stored = await journal(rig, 'buyer');
  assert.notEqual(stored?.snapshot.state, SESSION_STATES.CLOSED);
});

void test('a restarted check continues the history where the last one stopped', async (t) => {
  const rig = await activityRig(t);
  await rig.serve(1);
  rig.vm.expire();
  await rig.seller.close();
  await rig.activity.mention(60);
  let read = 0;
  rig.chain.beforeReceiptRead(async () => {
    read++;
  });
  let checks = 0;
  let found = await rig.observed();
  for (; !found && checks < 10; checks++) found = await rig.observed();
  assert.ok(checks > 0);
  assert.equal(found?.refundedAtomic, '960');
  assert.ok(read < 75, String(read));
});
