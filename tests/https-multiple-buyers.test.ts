import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { httpsMultiple } from './support/https-multiple';

const bounded = { timeout: 30_000 };

void test(
  'two HTTPS buyers use the same request ID concurrently and settle only their own charges',
  bounded,
  async (t) => {
    const f = await httpsMultiple(t);
    const { gateway, direct, vm, registry } = f;
    const baseline = vm.sends();
    await gateway.open();
    await direct.open();
    const opened = await registry.list();
    assert.equal(opened.length, 2);
    assert.notEqual(gateway.terms.buyerNodeId, direct.terms.buyerNodeId);
    assert.notEqual(gateway.terms.buyer, direct.terms.buyer);
    assert.equal(gateway.terms.sellerNodeId, direct.terms.sellerNodeId);
    assert.deepEqual(
      new Set(opened.map((row) => row.buyerNodeId)),
      new Set([gateway.terms.buyerNodeId, direct.terms.buyerNodeId]),
    );
    assert.notEqual(gateway.snapshot().channelId, direct.snapshot().channelId);
    assert.equal(vm.sends(), baseline + 2);
    const release = f.hold();
    const both = Promise.all([gateway.ask(2, 'abc'), direct.ask(2, '12345')]);
    try {
      await Promise.race([release.entered, both]);
      assert.equal(f.slots.full, true);
      assert.equal(f.generations(), 2);
      assert.equal(gateway.snapshot().cumulativeAtomic, '0');
      assert.equal(direct.snapshot().cumulativeAtomic, '0');
    } finally {
      release.finish();
    }
    const [first, second] = await both;
    assert.equal(first.text, 'abc');
    assert.equal(second.text, '12345');
    assert.equal((await gateway.session.status()).cumulativeAtomic, '40');
    assert.equal((await direct.session.status()).cumulativeAtomic, '56');
    assert.equal(vm.sends(), baseline + 2);
    assert.partialDeepStrictEqual(await gateway.session.close(), {
      chargedAtomic: '40',
      refundedAtomic: '9960',
    });
    assert.equal(await vm.balance(gateway.terms.buyer), 99_960n);
    assert.equal(await vm.balance(direct.terms.buyer), 90_000n);
    assert.deepEqual(
      (await registry.list()).map((row) => row.buyerNodeId),
      [direct.terms.buyerNodeId],
    );
    const original = direct.snapshot().channelId;
    assert.equal((await direct.ask(3, 'xy')).text, 'xy');
    assert.equal(direct.snapshot().channelId, original);
    assert.partialDeepStrictEqual(await direct.session.close(), {
      chargedAtomic: '88',
      refundedAtomic: '9912',
    });
    assert.equal(await vm.balance(direct.terms.buyer), 99_912n);
    assert.equal(await vm.balance(gateway.terms.buyer), 99_960n);
    assert.equal(vm.sends(), baseline + 4);
    assert.equal(f.generations(), 3);
  },
);

void test(
  'a second HTTPS buyer cannot open or fund beyond the seller session limit and can enter after settlement',
  bounded,
  async (t) => {
    const f = await httpsMultiple(t, 1);
    const { gateway, direct, vm, registry } = f;
    const baseline = vm.sends();
    await gateway.open();
    await assert.rejects(direct.open(), { code: SESSION_CODES.BUSY });
    assert.equal(vm.sends(), baseline + 1);
    assert.equal(await vm.balance(direct.terms.buyer), 100_000n);
    assert.equal((await registry.list()).length, 1);
    assert.equal(f.generations(), 0);
    assert.equal((await gateway.session.close()).chargedAtomic, '0');
    await direct.open();
    assert.equal((await direct.ask(2, 'ok!')).text, 'ok!');
    assert.equal((await direct.session.close()).chargedAtomic, '40');
    assert.equal(await vm.balance(direct.terms.buyer), 99_960n);
    assert.equal(await vm.balance(gateway.terms.buyer), 100_000n);
    assert.equal(vm.sends(), baseline + 4);
  },
);

void test(
  'aborting one HTTPS buyer leaves the other generation and approval intact',
  bounded,
  async (t) => {
    const f = await httpsMultiple(t);
    const { gateway, direct } = f;
    await gateway.open();
    await direct.open();
    const release = f.hold();
    const stop = new AbortController();
    const cancelled = gateway.ask(2, 'abc', stop.signal);
    const independent = direct.ask(2, '12345');
    try {
      await Promise.race([release.entered, cancelled, independent]);
      assert.equal(f.slots.full, true);
      stop.abort();
      await assert.rejects(cancelled, { code: PAID_EXECUTION_CODES.CANCELLED });
      assert.equal(await release.cancelled, 'abc');
    } finally {
      release.finish();
    }
    assert.equal((await independent).text, '12345');
    assert.equal(gateway.snapshot().cumulativeAtomic, '0');
    assert.equal((await direct.session.status()).cumulativeAtomic, '56');
    assert.equal((await direct.session.close()).chargedAtomic, '56');
    assert.equal(await f.vm.balance(direct.terms.buyer), 99_944n);
    assert.equal(f.generations(), 2);
  },
);
