import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BUYER_ROUTING_CODES } from '@gyblos/core/constants';

import { httpsMultiple } from './support/https-multiple';
import { httpsRecovery } from './support/https-recovery';
import { endpoint } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

const bounded = { ...NATIVE_TEST_OPTIONS, timeout: 30_000 };
const mixed = { native: endpoint, capacity: 1 };

void test(
  'Iroh recovers a lost HTTPS acknowledgement after restart and serves the next turn on the same deposit',
  bounded,
  async (t) => {
    const f = await httpsRecovery(t, endpoint);
    const { rig, firstId, observed } = f;
    observed.loseAck();
    assert.equal((await f.ask(0, 1)).approval.cumulativeAtomic, '40');
    const channelId = rig.a.seller().snapshot().channelId;
    assert.equal((await f.primaryRow())?.stored?.pending, true);
    assert.equal(f.nativeDials(), 0);
    assert.deepEqual(observed.counts(), {
      executions: 1,
      attempts: 1,
      approvals: 1,
    });
    await f.restart();
    assert.equal((await f.primaryRow())?.stored?.recoverable, true);
    assert.equal(await f.buyer().unresolved(firstId), false);
    assert.ok(f.nativeDials() > 0);
    assert.equal((await f.primaryRow())?.stored?.pending, false);
    assert.deepEqual(observed.counts(), {
      executions: 1,
      attempts: 2,
      approvals: 1,
    });
    assert.equal((await f.ask(0, 2)).approval.cumulativeAtomic, '80');
    assert.equal(rig.a.seller().snapshot().channelId, channelId);
    assert.equal(rig.offers[0]!.generations(), 2);
    assert.deepEqual(observed.counts(), {
      executions: 2,
      attempts: 3,
      approvals: 2,
    });
    assert.deepEqual(rig.a.calls, ['deposit']);
    assert.deepEqual(await f.settleFirst(), {
      chargedAtomic: '80',
      refundedAtomic: '9920',
    });
    assert.deepEqual(rig.a.calls, ['deposit', 'refund']);
  },
);

void test(
  'Iroh and HTTP/2 buyers share one generation slot in both directions without billing refused requests',
  bounded,
  async (t) => {
    const f = await httpsMultiple(t, 2, mixed);
    const { gateway, direct, registry, vm } = f;
    const baseline = vm.sends();
    await gateway.open();
    await direct.open();
    assert.equal((await registry.list()).length, 2);
    assert.notEqual(gateway.terms.buyerNodeId, direct.terms.buyerNodeId);
    assert.equal(gateway.terms.sellerNodeId, direct.terms.sellerNodeId);
    const firstChannel = gateway.snapshot().channelId;
    const otherChannel = direct.snapshot().channelId;
    assert.notEqual(firstChannel, otherChannel);
    for (const [active, waiting, id, text] of [
      [gateway, direct, 2, 'abc'],
      [direct, gateway, 3, '12345'],
    ] as const) {
      const before = waiting.snapshot();
      const count = f.generations();
      const release = f.hold();
      const answering = active.ask(id, text);
      try {
        await Promise.race([release.entered, answering]);
        assert.equal(f.slots.full, true);
        await assert.rejects(waiting.ask(id, 'busy'), {
          code: BUYER_ROUTING_CODES.BUSY,
          neverSent: true,
        });
        assert.equal(f.generations(), count + 1);
        assert.equal(f.slots.full, true);
        assert.partialDeepStrictEqual(await waiting.session.status(), {
          channelId: before.channelId,
          reservedAtomic: '0',
          cumulativeAtomic: before.cumulativeAtomic,
        });
        assert.equal(
          waiting.snapshot().cumulativeAtomic,
          before.cumulativeAtomic,
        );
        assert.equal(vm.sends(), baseline + 2);
      } finally {
        release.finish();
      }
      assert.equal((await answering).text, text);
      assert.equal(f.slots.full, false);
    }
    assert.equal(f.generations(), 2);
    assert.equal(gateway.snapshot().channelId, firstChannel);
    assert.equal(direct.snapshot().channelId, otherChannel);
    assert.equal((await gateway.session.close()).chargedAtomic, '40');
    assert.equal((await direct.session.close()).chargedAtomic, '56');
    assert.equal(await vm.balance(gateway.terms.buyer), 99_960n);
    assert.equal(await vm.balance(direct.terms.buyer), 99_944n);
    assert.equal(vm.sends(), baseline + 4);
    assert.equal((await registry.list()).length, 0);
  },
);

void test(
  'an idle Iroh buyer resumes the same approved channel over HTTPS without a second deposit or replay',
  bounded,
  async (t) => {
    const { direct, directOverHttps, registry, vm, generations } =
      await httpsMultiple(t, 2, mixed);
    const baseline = vm.sends();
    await direct.open();
    assert.equal((await direct.ask(2, 'one')).text, 'ok!');
    const channelId = direct.snapshot().channelId;
    assert.equal(direct.snapshot().cumulativeAtomic, '40');
    await direct.session.disconnect();
    await direct.session.settled();
    const resumed = directOverHttps();
    assert.partialDeepStrictEqual(await resumed.session.status(), {
      channelId,
      cumulativeAtomic: '40',
      reservedAtomic: '0',
    });
    assert.equal(generations(), 1);
    assert.equal((await resumed.ask(3, 'two')).text, 'ok!');
    assert.equal(resumed.snapshot().channelId, channelId);
    assert.equal((await registry.list()).length, 1);
    assert.equal(generations(), 2);
    assert.equal(vm.sends(), baseline + 1);
    assert.partialDeepStrictEqual(await resumed.session.close(), {
      chargedAtomic: '80',
      refundedAtomic: '9920',
    });
    assert.equal(await vm.balance(direct.terms.buyer), 99_920n);
    assert.equal(vm.sends(), baseline + 2);
    assert.equal((await registry.list()).length, 0);
  },
);
