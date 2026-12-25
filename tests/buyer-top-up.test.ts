import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  acceptedRequestCharge,
  finalizedKeyCharge,
  finalizedRequestCharge,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  SESSION_CODES,
  SESSION_TOP_UP_STATUS,
} from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import { ask, openRig } from './support/recharged-channel';
import type { Rig } from './support/unsent-opening';

const DEPOSIT = '30000';
const AMOUNT = '20000';
const TOTAL = '50000';
const CHARGED = '25000';
const { LANDED, SETTLED, UNKNOWN } = SESSION_TOP_UP_STATUS;
const signal = () => AbortSignal.timeout(10_000);

async function chargedRig(t: TestContext) {
  const opened = await openRig(t, DEPOSIT);
  await ask(opened.rig, CHARGED, DEPOSIT);
  return opened;
}

function port(rig: Rig) {
  const { topUp } = rig.buyer;
  assert.ok(topUp);
  return topUp;
}

const sign = async (rig: Rig, amount = AMOUNT) =>
  (await port(rig).prepare(signal()))(amount);

function send(rig: Rig, request: SessionTopUp) {
  const seller = rig.seller();
  assert.ok(seller.topUp);
  return seller.topUp(request, rig.terms.buyerNodeId);
}

const journal = async (rig: Rig) =>
  JSON.parse(await readFile(rig.buyerOptions.paths.state, 'utf8'));

void test('the buyer recharges its channel and spends the new total', async (t) => {
  const { rig } = await chargedRig(t);
  const request = await sign(rig);
  assert.equal(request.depositAtomic, DEPOSIT);
  assert.equal(rig.buyer.depositAtomic?.(), DEPOSIT);
  assert.equal(await send(rig, request), TOTAL);
  assert.equal(await port(rig).settle(true, signal()), SETTLED);
  assert.equal(rig.buyer.depositAtomic?.(), TOTAL);
  await ask(rig, '20000', '20000', '2');
  const closed = await rig.seller().close();
  assert.equal(closed.chargedAtomic, '45000');
  assert.equal(closed.refundedAtomic, '5000');
  await rig.buyer.reconcile(rig.observe);
  assert.equal(rig.buyer.snapshot().cumulativeAtomic, '45000');
});

void test('the signed recharge is on disk before it can leave, and a restart keeps it', async (t) => {
  const { rig } = await chargedRig(t);
  const request = await sign(rig);
  const { topUps } = await journal(rig);
  assert.equal(topUps.inFlight.transaction, request.transaction);
  assert.equal(topUps.inFlight.amountAtomic, AMOUNT);
  assert.equal(topUps.depositedAtomic, DEPOSIT);
  await send(rig, request);
  await rig.restartBuyer();
  assert.equal(port(rig).pending()?.amountAtomic, AMOUNT);
  await assert.rejects(port(rig).prepare(signal()), {
    code: SESSION_CODES.BUSY,
  });
  assert.equal(await port(rig).settle(true, signal()), SETTLED);
  assert.equal(rig.buyer.depositAtomic?.(), TOTAL);
});

void test('the channel keeps its confirmed balance while a recharge is unknown', async (t) => {
  const { rig } = await chargedRig(t);
  await sign(rig);
  assert.equal(await port(rig).settle(true, signal()), UNKNOWN);
  await assert.rejects(
    rig.buyer.begin({
      requestId: '3'.repeat(32),
      requestDigest: '3'.repeat(64),
      maxAtomic: '5001',
    }),
    { code: SESSION_CODES.LIMIT },
  );
  await ask(rig, '5000', '5000', '2');
  assert.equal(rig.buyer.snapshot().cumulativeAtomic, DEPOSIT);
});

void test('an expired recharge is dropped only after its deadline and allows another', async (t) => {
  const { rig } = await chargedRig(t);
  await sign(rig);
  const read = rig.buyerOptions.chainDeposit;
  assert.ok(read);
  const { lastValidBlockHeight } = (await journal(rig)).topUps.inFlight;
  let blockHeight = BigInt(lastValidBlockHeight);
  rig.buyerOptions.chainDeposit = async (...args) => {
    const found = await read(...args);
    return found && { ...found, blockHeight };
  };
  await rig.restartBuyer();
  assert.equal(await port(rig).settle(true, signal()), UNKNOWN);
  blockHeight += 1n;
  assert.equal(await port(rig).settle(true, signal()), SETTLED);
  assert.equal(port(rig).pending(), undefined);
  assert.equal(rig.buyer.depositAtomic?.(), DEPOSIT);
  await assert.rejects(port(rig).prepare(signal()), {
    code: SESSION_CODES.UNVERIFIED,
  });
  blockHeight = 0n;
  assert.equal(await send(rig, await sign(rig)), TOTAL);
});

void test('a deposit that is neither total stops further recharges', async (t) => {
  const { rig } = await chargedRig(t);
  const read = rig.buyerOptions.chainDeposit;
  assert.ok(read);
  let depositAtomic = DEPOSIT;
  let open = true;
  let blockHeight = 0n;
  rig.buyerOptions.chainDeposit = async (...args) => {
    const found = await read(...args);
    return found && { open, depositAtomic, blockHeight };
  };
  await rig.restartBuyer();
  depositAtomic = '40000';
  await assert.rejects(port(rig).prepare(signal()), {
    code: SESSION_CODES.UNVERIFIED,
  });
  depositAtomic = DEPOSIT;
  await sign(rig);
  blockHeight = BigInt(rig.vm.hints().lastValidBlockHeight) + 1n;
  depositAtomic = '40000';
  assert.equal(await port(rig).settle(true, signal()), UNKNOWN);
  await assert.rejects(port(rig).prepare(signal()), {
    code: SESSION_CODES.BUSY,
  });
  depositAtomic = DEPOSIT;
  open = false;
  assert.equal(await port(rig).settle(true, signal()), UNKNOWN);
  open = true;
  assert.equal(await port(rig).settle(true, signal()), SETTLED);
  depositAtomic = '40000';
  await assert.rejects(port(rig).prepare(signal()), {
    code: SESSION_CODES.UNVERIFIED,
  });
});

void test('the buyer never signs a recharge outside its limits', async (t) => {
  const { rig, clock } = await openRig(t, DEPOSIT);
  await assert.rejects(port(rig).prepare(signal()), {
    code: SESSION_CODES.LIMIT,
  });
  await ask(rig, CHARGED, DEPOSIT);
  for (const amount of ['9999', '995001'])
    await assert.rejects(sign(rig, amount), { code: SESSION_CODES.LIMIT });
  assert.equal(port(rig).pending(), undefined);
  const { now } = clock;
  clock.now = rig.terms.expiresAt - 1000;
  await assert.rejects(sign(rig));
  clock.now = now;
  await rig.buyer.closing?.();
  await assert.rejects(sign(rig), { code: SESSION_CODES.CLOSED });
  assert.equal((await journal(rig)).topUps, undefined);
});

void test('a channel never receives more than 5 USDC in total', async (t) => {
  const spent = '990000';
  const { rig } = await openRig(t, '1000000', 7_000_000n);
  for (const id of ['1', '2', '3', '4']) {
    rig.vm.expireBlockhash();
    await ask(rig, spent, spent, id);
    await send(rig, await sign(rig, spent));
    assert.equal(await port(rig).settle(true, signal()), SETTLED);
  }
  await ask(rig, spent, spent, '5');
  assert.equal(rig.buyer.depositAtomic?.(), '4960000');
  await assert.rejects(sign(rig, '40001'), { code: SESSION_CODES.LIMIT });
  assert.equal(await send(rig, await sign(rig, '40000')), '5000000');
});

void test('a channel never signs more than sixteen recharges', async (t) => {
  const { rig } = await chargedRig(t);
  const { state } = rig.buyerOptions.paths;
  const stored = await journal(rig);
  const topUps = { depositedAtomic: DEPOSIT, sent: 16, sentAt: 1 };
  await rig.buyer.dispose();
  await writeFile(state, JSON.stringify({ ...stored, topUps }));
  await rig.restartBuyer();
  await assert.rejects(sign(rig), { code: SESSION_CODES.LIMIT });
});

void test('a channel full of requests is not recharged, counting the released ones', async (t) => {
  const { maxChannelRequests } = BATCH_SESSION_DEFAULTS;
  const { rig, channelId } = await chargedRig(t);
  const request = {
    requestId: '2'.padStart(32, '0'),
    requestDigest: '2'.padStart(64, '0'),
    maxAtomic: '100',
  };
  await rig.buyer.begin(request);
  await rig.buyer.releaseDeclined?.(channelId, request, true);
  Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests: 2 });
  t.after(() => Object.assign(BATCH_SESSION_DEFAULTS, { maxChannelRequests }));
  await assert.rejects(sign(rig), { code: SESSION_CODES.LIMIT });
});

void test('a recharge that lands before the close returns with it', async (t) => {
  const { rig } = await chargedRig(t);
  await send(rig, await sign(rig));
  const closed = await rig.seller().close();
  assert.equal(closed.refundedAtomic, '25000');
  await rig.buyer.reconcile(rig.observe);
  assert.equal(await port(rig).settle(true, signal()), UNKNOWN);
  const stored = await inspectBatchSession(rig.buyerOptions.paths);
  assert.equal(stored?.settlementRefundAtomic, '25000');
});

void test('a charge on a recharged channel is reviewed only against its recorded close', async (t) => {
  const { rig } = await chargedRig(t);
  await send(rig, await sign(rig));
  assert.equal(await port(rig).settle(true, signal()), SETTLED);
  const { paths } = rig.buyerOptions;
  const { terms } = rig;
  const reference = {
    channelId: rig.buyer.snapshot().channelId,
    sellerNodeId: terms.sellerNodeId,
    requestId: '1'.padStart(32, '0'),
    baseAtomic: '0',
  };
  const policy = {
    version: BUYER_API.VERSION,
    policyId: '1'.repeat(32),
    model: 'synthetic',
    maxTokens: 10,
    payer: terms.buyer,
    network: terms.network,
    mint: terms.mint,
    maxAtomic: '100000',
  };
  const accepted = await acceptedRequestCharge(paths, reference, policy);
  assert.equal(accepted?.depositAtomic, TOTAL);
  const review = () =>
    finalizedRequestCharge(paths, 'http://127.0.0.1:9', reference, policy);
  assert.equal(await review(), undefined);
  const { requestDigest } = (await journal(rig)).requests[reference.requestId];
  const reviewKey = () =>
    finalizedKeyCharge(
      paths,
      { ...reference, maxAtomic: DEPOSIT, executionDigest: requestDigest },
      policy,
      terms.buyerNodeId,
      async () => assert.fail('a payout of a recharged channel was trusted'),
    );
  assert.equal(await reviewKey(), undefined);
  await rig.seller().close();
  await rig.buyer.reconcile(rig.observe);
  assert.equal((await review())?.chargeAtomic, CHARGED);
  assert.equal(await reviewKey(), CHARGED);
});

void test('a landed recharge is spendable only after the seller acknowledges it, also after a restart', async (t) => {
  const { rig } = await chargedRig(t);
  const request = await sign(rig);
  await send(rig, request);
  assert.equal(await port(rig).settle(false, signal()), LANDED);
  await rig.restartBuyer();
  assert.equal(port(rig).landed(), true);
  assert.equal(port(rig).pending()?.transaction, request.transaction);
  assert.equal(rig.buyer.depositAtomic?.(), DEPOSIT);
  assert.equal(await port(rig).settle(true, signal()), SETTLED);
  assert.equal(port(rig).landed(), false);
  assert.equal(rig.buyer.depositAtomic?.(), TOTAL);
});

void test('no recharge is signed while a signed approval has no acknowledgement', async (t) => {
  const { rig } = await openRig(t, DEPOSIT);
  await ask(rig, '5000', '5000');
  const request = {
    requestId: '2'.padStart(32, '0'),
    requestDigest: '2'.padStart(64, '0'),
    maxAtomic: '5000',
  };
  const signRecharge = await port(rig).prepare(signal());
  await rig.buyer.begin(request);
  await rig.seller().reserve(request, rig.terms.buyerNodeId);
  const bill = await rig.seller().finish(request.requestId, '5000');
  const voucher = await rig.buyer.approve(bill, '5000');
  assert.equal(rig.buyer.snapshot().reservedAtomic, '0');
  assert.equal(port(rig).doubtful(), true);
  const refused = { code: SESSION_CODES.BUSY };
  await assert.rejects(signRecharge(AMOUNT), refused);
  await assert.rejects(port(rig).prepare(signal()), refused);
  assert.equal((await journal(rig)).topUps, undefined);
  await rig.seller().accept(bill, voucher, rig.terms.buyerNodeId);
  await rig.buyer.acknowledge(request.requestId);
  assert.equal((await signRecharge('10000')).amountAtomic, '10000');
});

void test('a channel that ends before a recharge could finish is not recharged', async (t) => {
  const { rig, clock } = await chargedRig(t);
  clock.now = rig.terms.expiresAt - 100_000;
  await assert.rejects(port(rig).prepare(signal()), {
    code: SESSION_CODES.CLOSED,
  });
  clock.now--;
  assert.equal((await sign(rig)).amountAtomic, AMOUNT);
});

void test('nothing is signed once a close was asked for', async (t) => {
  const { rig } = await chargedRig(t);
  const signRecharge = await port(rig).prepare(signal());
  await port(rig).halt();
  assert.equal(port(rig).halted(), true);
  await assert.rejects(signRecharge(AMOUNT), { code: SESSION_CODES.CLOSED });
  assert.equal((await journal(rig)).topUps, undefined);
});
