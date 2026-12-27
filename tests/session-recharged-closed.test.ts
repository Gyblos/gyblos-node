import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { paidChannelEligibility } from '@gyblos/buyer/channel-eligibility';
import { keyCharges } from '@gyblos/buyer/session-key-proof';
import { NO_SPENDING_CAP_ATOMIC } from '@gyblos/config/batch-session';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import {
  batchSessionSpent,
  inspectBatchPool,
} from '@gyblos/payments-upto/batch-session';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';

import { submitTopUp } from './support/channel-top-up';
import { rechargingPool } from './support/recharging-pool';

const BIG = 1998;
const BASE = 14_400;
const TOTAL = 44_400;
const LAST = 1000;
const CHARGE = 8016;

type Fixture = Awaited<ReturnType<typeof rechargingPool>>;
interface Doubt {
  collected: boolean;
  answered?: boolean;
  blocks?: boolean;
}
interface Asked {
  requestId: string;
  requestDigest: string;
  maxAtomic: string;
  accepted: boolean;
}

function poolHome(t: TestContext, f: Fixture) {
  const { GYBLOS_HOME } = process.env;
  const environment = { GYBLOS_HOME: join(f.rig.root, 'multi') };
  Object.assign(process.env, environment);
  t.after(() => {
    if (GYBLOS_HOME === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = GYBLOS_HOME;
  });
  return environment;
}

async function pendingQuestion(f: Fixture) {
  const { state } = batchPoolChannelPaths(f.paths, f.rig.terms.sellerNodeId);
  const { requests } = JSON.parse(await readFile(state, 'utf8'));
  const asked = Object.values<Asked>(requests).find(
    (request) => !request.accepted,
  );
  assert.ok(asked);
  return asked;
}

async function closedAfterDoubt(
  t: TestContext,
  { collected, answered = true, blocks = false }: Doubt,
) {
  let visible = false;
  const f = await rechargingPool(t, {
    blocks,
    async topUp(request, send) {
      if (answered) return send(request);
      if (f.sent.length === 1) await submitTopUp(f.rig, request.transaction);
      return sessionFail(SESSION_CODES.UNAVAILABLE);
    },
  });
  const read = f.rig.observe;
  f.rig.observe = async (id) => (visible ? read(id) : undefined);
  const environment = poolHome(t, f);
  await f.ask(1798, BIG);
  await f.until(({ recharged }) =>
    answered
      ? recharged?.depositAtomic === String(TOTAL)
      : f.sent.length === 2 && !!recharged?.pendingAtomic,
  );
  f.loseAcceptance(collected, 1);
  await f.ask(LAST).catch(() => undefined);
  await f.host().close();
  const signed = Number((await f.stored())?.snapshot.cumulativeAtomic);
  const asked = await pendingQuestion(f);
  const settled = await f.rig.seller().close();
  await f.restart();
  const { terms } = f.rig;
  let chainReads = 0;
  const { confirmKeyCharge } = keyCharges(
    {
      endpoint: { id: () => ({ toString: () => terms.buyerNodeId }) },
      role: { rpcUrl: 'http://127.0.0.1:9' },
    } as unknown as Parameters<typeof keyCharges>[0],
    {
      observeSettlement: async () => {
        chainReads++;
        return undefined;
      },
    },
    true,
    async (signal, id) => f.host().reconcile(signal, id),
  );
  return {
    ...f,
    settled,
    signed,
    chainReads: () => chainReads,
    show: () => void (visible = true),
    keyCharge: (deadlineMs: number) =>
      confirmKeyCharge(
        {
          ...asked,
          executionDigest: asked.requestDigest,
          sellerNodeId: terms.sellerNodeId,
        },
        { payer: terms.buyer, network: terms.network, mint: terms.mint },
        AbortSignal.timeout(deadlineMs),
        true,
      ).catch(() => undefined),
    eligible: async () => {
      const { blocker } = await paidChannelEligibility(
        environment,
        {
          payer: terms.buyer,
          network: terms.network,
          mint: terms.mint,
          nodeId: terms.sellerNodeId,
          owner: terms.owner,
          maxAtomic: '100',
          replacementAuthorized: false,
          renewalPolicy: {
            depositAtomic: terms.depositAtomic,
            whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
            renewalBudgetAtomic: NO_SPENDING_CAP_ATOMIC,
          },
        },
        () => f.clock.now,
        async () => SESSION_STATES.OPEN,
        AbortSignal.timeout(5000),
      );
      return blocker;
    },
  };
}

async function settlesOnce(f: Awaited<ReturnType<typeof closedAfterDoubt>>) {
  const { sellerNodeId } = f.rig.terms;
  const total = Number(f.settled.chargedAtomic);
  assert.equal(f.settled.refundedAtomic, String(TOTAL - total));
  assert.equal(await f.keyCharge(1500), undefined);
  assert.equal(await f.eligible(), SESSION_CODES.STATUS_UNKNOWN);
  f.show();
  assert.equal(await f.keyCharge(9000), String(total - BASE));
  assert.equal(f.chainReads(), 0);
  assert.equal(await f.host().unresolved(sellerNodeId), false);
  const stored = await f.stored();
  assert.equal(stored?.snapshot.state, SESSION_STATES.CLOSED);
  assert.equal(stored.archivedProof, true);
  assert.equal(batchSessionSpent(stored), String(total));
  assert.equal(stored.settlementRefundAtomic, String(TOTAL - total));
  assert.equal(await f.eligible(), null);
  f.nextQuestion('another one');
  await assert.rejects(f.ask(10));
  const [row] = await inspectBatchPool(f.paths);
  assert.notEqual(row?.stored?.snapshot.channelId, stored.snapshot.channelId);
  assert.equal(row?.priorSpentAtomic, String(total));
  assert.equal(row.stored?.recharged, undefined);
}

for (const [collected, name] of [
  [true, 'its seller collected'],
  [false, 'its seller never got'],
] as const) {
  void test(`a recharged channel that ended with an answer ${name} frees the key and the seller`, async (t) => {
    const f = await closedAfterDoubt(t, { collected });
    const charged = Number(f.settled.chargedAtomic) - BASE;
    assert.equal(charged, collected ? CHARGE : 0);
    await settlesOnce(f);
  });

  void test(`a recharged channel that ended with a part ${name} frees the key and the seller`, async (t) => {
    const f = await closedAfterDoubt(t, { collected, blocks: true });
    const charged = Number(f.settled.chargedAtomic);
    assert.ok(charged > BASE);
    assert.equal(charged === f.signed, collected);
    await settlesOnce(f);
  });

  void test(`a recharge without a reply and an answer ${name} are settled exactly by the close`, async (t) => {
    const f = await closedAfterDoubt(t, { collected, answered: false });
    await settlesOnce(f);
  });
}
