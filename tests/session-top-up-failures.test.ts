import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test, type TestContext } from 'node:test';

import {
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit';
import { TransactionOnchainFailureError } from '@x402/svm';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';

import { batchDeferred } from './support/batch-deferred';
import { topUpTransaction } from './support/channel-top-up';
import { ask, openRig } from './support/recharged-channel';
import type { Rig } from './support/unsent-opening';

const TIMED = { timeout: 60_000 };

const DEPOSIT = '30000';
const AMOUNT = '20000';
const TOTAL = '50000';

async function chargedRig(t: TestContext) {
  const opened = await openRig(t, DEPOSIT);
  await ask(opened.rig, '25000', DEPOSIT);
  return opened;
}

async function topUpRequest(rig: Rig): Promise<SessionTopUp> {
  rig.vm.expireBlockhash();
  return {
    channelId: rig.buyer.snapshot().channelId,
    depositAtomic: DEPOSIT,
    amountAtomic: AMOUNT,
    transaction: await topUpTransaction(rig, AMOUNT),
  };
}

const signatureOf = (wire: string) =>
  getSignatureFromTransaction(
    getTransactionDecoder().decode(Buffer.from(wire, 'base64')),
  );

function send(rig: Rig, request: SessionTopUp) {
  const seller = rig.seller();
  assert.ok(seller.topUp);
  return seller.topUp(request, rig.terms.buyerNodeId);
}

function failOnChain(t: TestContext, rig: Rig) {
  const { signer } = rig.vm;
  const wires = new Set<string>();
  const failing = batchDeferred<void>();
  const send = t.mock.method(
    signer,
    'sendTransaction',
    async (wire: string) => {
      wires.add(wire);
      return signatureOf(wire);
    },
  );
  const confirm = t.mock.method(
    signer,
    'confirmTransaction',
    async (signature: string) => {
      failing.resolve();
      throw new TransactionOnchainFailureError(signature);
    },
  );
  return {
    failing: failing.promise,
    sends: () => wires.size,
    restore() {
      send.mock.restore();
      confirm.mock.restore();
    },
  };
}

void test('recharges that fail on chain stop at a fixed number and leave no transaction', async (t) => {
  const { rig } = await chargedRig(t);
  const { sends, restore } = failOnChain(t, rig);
  const attempts = BATCH_SESSION_DEFAULTS.maxChannelTopUps;
  for (let attempt = 0; attempt < attempts; attempt++)
    await assert.rejects(send(rig, await topUpRequest(rig)), {
      code: SESSION_CODES.UNAVAILABLE,
    });
  assert.equal(sends(), attempts);
  await rig.restart();
  await assert.rejects(send(rig, await topUpRequest(rig)), {
    code: SESSION_CODES.LIMIT,
  });
  assert.equal(sends(), attempts);
  const journal = JSON.parse(
    await readFile(rig.sellerOptions.paths.state, 'utf8'),
  );
  assert.equal(journal.topUps.sent, attempts);
  assert.deepEqual(
    Object.keys(journal.pending).filter((key) => key.endsWith(':wire')),
    [],
  );
  restore();
  const closed = await rig.seller().close();
  assert.equal(closed.chargedAtomic, '25000');
});

void test('a second recharge waits while the first can still reach the chain', async (t) => {
  const { rig } = await chargedRig(t);
  const read = rig.sellerOptions.chainDeposit;
  assert.ok(read);
  rig.sellerOptions.chainDeposit = async () => DEPOSIT;
  rig.sellerOptions.openingConfirmMs = 50;
  await rig.restart();
  const first = await topUpRequest(rig);
  await assert.rejects(send(rig, first), { code: SESSION_CODES.UNAVAILABLE });
  const second = await topUpRequest(rig);
  assert.notEqual(second.transaction, first.transaction);
  const sent = rig.vm.sends();
  await assert.rejects(send(rig, second), { code: SESSION_CODES.BUSY });
  await rig.restart();
  await assert.rejects(send(rig, second), { code: SESSION_CODES.BUSY });
  assert.equal(rig.vm.sends(), sent);
  rig.sellerOptions.chainDeposit = read;
  await rig.restart();
  assert.equal(await send(rig, second), TOTAL);
  assert.equal(rig.vm.sends(), sent);
});

void test('a recharge that never reached the chain stops blocking once it cannot land', async (t) => {
  const { rig, clock } = await chargedRig(t);
  rig.sellerOptions.openingConfirmMs = 50;
  delete rig.sellerOptions.pollMs;
  await rig.restart();
  const lost = t.mock.method(
    rig.vm.signer,
    'sendTransaction',
    async (wire: string) => signatureOf(wire),
  );
  const unconfirmed = t.mock.method(
    rig.vm.signer,
    'confirmTransaction',
    async () => {
      throw new Error('Synthetic confirmation unavailable');
    },
  );
  await assert.rejects(send(rig, await topUpRequest(rig)), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  lost.mock.restore();
  unconfirmed.mock.restore();
  const next = await topUpRequest(rig);
  await assert.rejects(send(rig, next), { code: SESSION_CODES.BUSY });
  clock.now += BATCH_SESSION_DEFAULTS.topUpExpiryMs;
  assert.equal(await send(rig, next), TOTAL);
});

void test('an idle channel is not closed while its recharge is running', async (t) => {
  const { rig, clock } = await chargedRig(t);
  const arrived = batchDeferred<void>();
  const settled = batchDeferred<void>();
  const read = rig.sellerOptions.chainDeposit;
  assert.ok(read);
  rig.sellerOptions.chainDeposit = async (id) => {
    arrived.resolve();
    await settled.promise;
    return read(id);
  };
  await rig.restart();
  const recharge = send(rig, await topUpRequest(rig));
  await arrived.promise;
  clock.now += 2000;
  await rig.seller().tick();
  settled.resolve();
  assert.equal(await recharge, TOTAL);
});

void test('a chain that cannot be read answers unavailable', async (t) => {
  const { rig } = await chargedRig(t);
  rig.sellerOptions.chainDeposit = async () => {
    throw new Error('synthetic RPC failure');
  };
  await rig.restart();
  await assert.rejects(send(rig, await topUpRequest(rig)), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});

void test(
  'a recharge that fails after the wait ended leaves no transaction',
  TIMED,
  async (t) => {
    const { rig } = await chargedRig(t);
    const { failing } = failOnChain(t, rig);
    const simulating = batchDeferred<void>();
    const simulated = batchDeferred<void>();
    t.mock.method(rig.vm.signer, 'simulateTransaction', () => {
      simulating.resolve();
      return simulated.promise;
    });
    await rig.restart();
    const request = await topUpRequest(rig);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const ended = assert.rejects(send(rig, request), {
      code: SESSION_CODES.UNAVAILABLE,
    });
    await simulating.promise;
    t.mock.timers.tick(BATCH_SESSION_DEFAULTS.operationMs);
    await ended;
    t.mock.timers.reset();
    simulated.resolve();
    await failing;
    await rig.seller().dispose();
    const { pending } = JSON.parse(
      await readFile(rig.sellerOptions.paths.state, 'utf8'),
    );
    assert.deepEqual(
      Object.keys(pending).filter((key) => key.endsWith(':wire')),
      [],
    );
  },
);

void test('a recharge whose bytes sit inside the one in doubt still waits', async (t) => {
  const { rig, clock } = await chargedRig(t);
  const request = await topUpRequest(rig);
  const { state } = rig.sellerOptions.paths;
  await rig.seller().dispose();
  const journal = JSON.parse(await readFile(state, 'utf8'));
  journal.topUps = { depositedAtomic: DEPOSIT, sent: 1, sentAt: clock.now };
  journal.pending[
    `batch:topup:${rig.terms.network}:AAAA${request.transaction}`
  ] = '1'.repeat(64);
  await writeFile(state, JSON.stringify(journal));
  await rig.restart();
  await assert.rejects(send(rig, request), { code: SESSION_CODES.BUSY });
});

void test(
  'a recharge confirmed before its sender finished does not hold back the next one',
  TIMED,
  async (t) => {
    const { rig } = await chargedRig(t);
    const { signer } = rig.vm;
    const confirming = batchDeferred<void>();
    const confirmed = batchDeferred<void>();
    const confirm = signer.confirmTransaction.bind(signer);
    t.mock.method(
      signer,
      'confirmTransaction',
      async (...args: Parameters<typeof confirm>) => {
        confirming.resolve();
        await confirmed.promise;
        return confirm(...args);
      },
    );
    await rig.restart();
    const request = await topUpRequest(rig);
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const recorded = send(rig, request);
    await confirming.promise;
    t.mock.timers.tick(BATCH_SESSION_DEFAULTS.operationMs);
    assert.equal(await recorded, TOTAL);
    t.mock.timers.reset();
    confirmed.resolve();
    await rig.restart();
    const next = {
      ...(await topUpRequest(rig)),
      depositAtomic: TOTAL,
      transaction: await topUpTransaction(rig, '10000'),
      amountAtomic: '10000',
    };
    assert.equal(await send(rig, next), '60000');
  },
);

void test('a seller stopped before it forgot a recorded recharge takes the next one at once', async (t) => {
  const { rig } = await chargedRig(t);
  const first = await topUpRequest(rig);
  assert.equal(await send(rig, first), TOTAL);
  await rig.seller().dispose();
  const { state } = rig.sellerOptions.paths;
  const journal = JSON.parse(await readFile(state, 'utf8'));
  journal.pending[
    `batch:topup:${rig.terms.network}:${first.transaction}:completed`
  ] = '1'.repeat(64);
  await writeFile(state, JSON.stringify(journal));
  await rig.restart();
  const next = {
    ...(await topUpRequest(rig)),
    depositAtomic: TOTAL,
    transaction: await topUpTransaction(rig, '10000'),
    amountAtomic: '10000',
  };
  assert.equal(await send(rig, next), '60000');
});

void test('a refused copy with another signature keeps the transaction of the one in doubt', async (t) => {
  const { rig } = await chargedRig(t);
  rig.sellerOptions.chainDeposit = async () => DEPOSIT;
  rig.sellerOptions.openingConfirmMs = 50;
  await rig.restart();
  const { signer } = rig.vm;
  t.mock.method(signer, 'confirmTransaction', async () => {
    throw new Error('Synthetic confirmation unavailable');
  });
  const request = await topUpRequest(rig);
  await assert.rejects(send(rig, request), { code: SESSION_CODES.UNAVAILABLE });
  const wires = async () => {
    const { pending } = JSON.parse(
      await readFile(rig.sellerOptions.paths.state, 'utf8'),
    );
    return Object.keys(pending).filter((key) => key.endsWith(':wire'));
  };
  const kept = await wires();
  assert.equal(kept.length, 1);
  const copy = Buffer.from(request.transaction, 'base64');
  const signed = copy.findIndex((byte, index) => index > 0 && byte !== 0);
  copy[signed] = copy[signed]! ^ 1;
  await assert.rejects(
    send(rig, { ...request, transaction: copy.toString('base64') }),
    { code: SESSION_CODES.BUSY },
  );
  assert.deepEqual(await wires(), kept);
});

void test(
  'a settled channel is released without waiting for its unfinished recharge',
  { timeout: 60_000 },
  async (t) => {
    const { rig } = await chargedRig(t);
    const simulating = batchDeferred<void>();
    const simulated = batchDeferred<void>();
    const held = t.mock.method(rig.vm.signer, 'simulateTransaction', () => {
      simulating.resolve();
      return simulated.promise;
    });
    await rig.restart();
    const request = await topUpRequest(rig);
    const recharge = send(rig, request).catch(() => undefined);
    await simulating.promise;
    held.mock.restore();
    await rig.seller().close();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await rig.seller().dispose();
    t.mock.timers.reset();
    simulated.resolve();
    await recharge;
  },
);
