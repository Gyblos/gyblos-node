// Real product startup, encrypted loopback and durable delegated authority; engine and finance are synthetic.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { QUESTION_LINE } from '@gyblos/buyer/question-line';
import {
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

import { blockTestMeter } from '../support/batch-block-product';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

void test(
  'native buyer keys constrain signed session quotes and retain approved usage across a product restart',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const limits: number[] = [];
    const host = await sessionProductHost(undefined, undefined, {
      meter: paidAcceptanceMeter,
      observe: (input) => limits.push(input.maxTokens),
    });
    t.after(host.close);
    const { ask, owner } = await buyerClient(host, request);
    const first = await ask(64);
    assert.equal(first.status, 200, await first.clone().text());
    const firstReply = await first.json();
    assert.equal(firstReply.gyblos_payment.maxAtomic, '139');
    assert.equal(firstReply.gyblos_payment.chargedAtomic, null);
    const firstUsage = BigInt(firstReply.gyblos_payment.session.approvedAtomic);
    assert.ok(firstUsage > 0n);
    const path = rolePathIn(
      process.env,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerConfig,
    );
    const config = parseBuyerSelectionConfig(
      parseBuyerConfigToml(await readFile(path, 'utf8')),
    );
    config.request.maxTokens = 256;
    await writeFile(path, serializeBuyerConfigDocument(config));
    await host.restartBuyer();
    const second = await ask(1024);
    assert.equal(second.status, 200, await second.clone().text());
    const secondReply = await second.json();
    assert.equal(secondReply.gyblos_payment.maxAtomic, '538');
    const status = await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url));
    const snapshot = parseBuyerApiKeysReply(await status.json()).snapshot;
    const spent =
      firstUsage + BigInt(secondReply.gyblos_payment.session.approvedAtomic);
    assert.equal(snapshot.keys[0]?.spentAtomic, String(spent));
    assert.equal(snapshot.keys[0]?.approvedAtomic, String(spent));
    assert.equal(snapshot.keys[0]?.settledAtomic, '0');
    assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
    assert.equal(snapshot.blocked, false);
    const withoutMaximum = await ask();
    assert.equal(
      withoutMaximum.status,
      200,
      await withoutMaximum.clone().text(),
    );
    assert.deepEqual(limits, [
      64,
      config.request.maxTokens,
      config.request.maxTokens,
    ]);
    const prior = (await withoutMaximum.json()).gyblos_payment.session
      .approvedAtomic;
    let total = spent + BigInt(prior);
    const simultaneous = await Promise.all([ask(64), ask(64), ask(64)]);
    for (const answer of simultaneous) {
      assert.equal(answer.status, 200, await answer.clone().text());
      const approval = (await answer.json()).gyblos_payment.session;
      assert.ok(BigInt(approval.approvedAtomic) > 0n);
      total += BigInt(approval.approvedAtomic);
    }
    const final = parseBuyerApiKeysReply(
      await (
        await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url))
      ).json(),
    ).snapshot;
    assert.equal(final.keys[0]?.reservedAtomic, '0');
    assert.equal(final.blocked, false);
    assert.equal(final.keys[0]?.spentAtomic, String(total));
    const narrow = await buyerClient(host, request, '400');
    const refused = await narrow.ask(256);
    assert.notEqual(refused.status, 200);
    const refusal = await refused.json();
    assert.equal(refusal.error[BUYER_API.NEVER_SENT_FIELD], true);
    const narrowKey = parseBuyerApiKeysReply(
      await (
        await narrow.owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url))
      ).json(),
    ).snapshot.keys.find((key) => key.limitAtomic === '400');
    assert.equal(narrowKey?.spentAtomic, '0');
    assert.equal(narrowKey?.reservedAtomic, '0');
    assert.equal(host.finance.approvals(), 6);
    assert.deepEqual(host.finance.calls, ['deposit']);
  },
);

for (const meter of [paidAcceptanceMeter, blockTestMeter])
  void test(
    'a seller engine failure releases its delegated reservation without review across a restart' +
      (meter.stablePrefix ? ' with block delivery' : ''),
    {
      skip: NATIVE_CAPABILITY.transportSkip,
    },
    async (t) => {
      const request = globalThis.fetch;
      const host = await sessionProductHost(undefined, undefined, {
        meter,
        observe: () => {},
      });
      t.after(host.close);
      const { ask, owner } = await buyerClient(host, request);
      const status = async () =>
        parseBuyerApiKeysReply(
          await (
            await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url))
          ).json(),
        ).snapshot;
      const first = await ask(64);
      assert.equal(first.status, 200, await first.clone().text());
      const paid = (await first.json()).gyblos_payment.session;
      host.engine.fail(true);
      const broken = await ask(64);
      assert.equal(broken.status, 503);
      assert.match(
        await broken.text(),
        new RegExp(PAID_EXECUTION_CODES.ENGINE),
      );
      for (const restart of [false, true]) {
        if (restart) await host.restartBuyer();
        const current = await status();
        assert.equal(current.blocked, false);
        assert.equal(current.keys[0]?.reservedAtomic, '0');
        assert.equal(current.keys[0]?.spentAtomic, paid.approvedAtomic);
      }
      assert.deepEqual(host.finance.calls, ['deposit']);
    },
  );

void test(
  'an overflowing or cancelled single-channel waiter never runs or holds delegated funds',
  {
    skip: NATIVE_CAPABILITY.transportSkip,
  },
  async (t) => {
    const request = globalThis.fetch;
    let ready = () => {};
    const started = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const host = await sessionProductHost(undefined, undefined, {
      meter: paidAcceptanceMeter,
      observe: ready,
    });
    t.after(host.close);
    const { ask, owner } = await buyerClient(host, request);
    host.engine.hold();
    const active = ask(64);
    try {
      await started;
      const cancel = new AbortController();
      const competing = Array.from(
        { length: QUESTION_LINE.maxHeldPerKey },
        () => ask(64, cancel.signal),
      );
      const done = Promise.allSettled(competing);
      const overflow = await Promise.race(competing);
      assert.equal(overflow.status, 429);
      const running = parseBuyerApiKeysReply(
        await (
          await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url))
        ).json(),
      ).snapshot;
      assert.equal(running.keys[0]?.spentAtomic, '0');
      assert.equal(running.keys[0]?.reservedAtomic, '139');
      assert.equal(host.engine.attempts(), 1);
      cancel.abort();
      const results = await done;
      assert.equal(
        results.filter((answer) => answer.status === 'rejected').length,
        competing.length - 1,
      );
    } finally {
      host.engine.release();
    }
    const served = await active;
    assert.equal(served.status, 200, await served.clone().text());
    const snapshot = parseBuyerApiKeysReply(
      await (
        await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url))
      ).json(),
    ).snapshot;
    assert.equal(snapshot.keys[0]?.reservedAtomic, '0');
    assert.equal(host.engine.attempts(), 1);
    assert.equal(host.finance.approvals(), 1);
  },
);
