import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import test from 'node:test';

import { setBuyerWhenExhausted } from '@gyblos/buyer/auto-settings';
import {
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { BUYER_API, parseBuyerApiPolicy } from '@gyblos/protocol/buyer-api';
import {
  BUYER_API_KEYS,
  parseBuyerApiKeysReply,
} from '@gyblos/protocol/buyer-api-keys';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { buyerChannel } from '../support/buyer-channel';
import { probeChannelEligibility } from '../support/channel-eligibility-probe';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { paidAcceptanceMeter } from '../support/paid-acceptance-engine';
import { buyerClient } from '../support/session-product-client';
import { sessionProductHost } from '../support/session-product-host';

const LONG_ANSWER = {
  meter: paidAcceptanceMeter,
  observe: () => {},
  maxTokens: 4096,
  contextTokens: 8192,
};

const HOLD = {
  owner: 'closed by hand by its owner',
  seller: 'closed by its seller',
} as const;

for (const by of [HOLD.owner, HOLD.seller])
  void test(
    `an API key ${by === HOLD.owner ? 'waits, with no deposit or dispatch,' : 'continues with one new deposit'} after a channel ${by}, across restart`,
    { skip: NATIVE_CAPABILITY.transportSkip },
    async (t) => {
      const request = globalThis.fetch;
      const host = await sessionProductHost();
      t.after(host.close);
      const { ask, owner } = await buyerClient(host, request);
      const first = await ask(64);
      assert.equal(first.status, 200, await first.clone().text());
      const existing = await buyerChannel();
      assert.ok(existing?.snapshot.channelId);
      const { channelId, cumulativeAtomic } = existing.snapshot;
      if (by === HOLD.owner)
        await host
          .buyer()
          .closeChannel?.(existing.terms.sellerNodeId, t.signal);
      else
        host.finance.settled.set(channelId, {
          channelId,
          chargedAtomic: cumulativeAtomic,
          refundedAtomic: String(
            BigInt(existing.terms.depositAtomic) - BigInt(cumulativeAtomic),
          ),
          transaction: 'syntheticConfirmedClose',
        });
      assert.ok(host.finance.settled.has(channelId));
      const deposits = () =>
        host.finance.calls.filter((call) => call === 'deposit').length;
      const probe = (picker = false) =>
        probeChannelEligibility(host, owner, existing.terms, picker);
      for (const restart of [false, true]) {
        if (restart) await host.restartBuyer();
        const eligibility = await probe();
        const picker = await probe(true);
        assert.equal(picker.blocker, null);
        const reply = await ask(64);
        if (by === HOLD.owner) {
          assert.equal(eligibility.blocker, SESSION_CODES.CLOSED);
          assert.equal(picker.channelRemainingAtomic, null);
          assert.equal(reply.status, 400, await reply.clone().text());
          assert.equal(reply.headers.get('x-should-retry'), 'false');
          const { error } = await reply.json();
          assert.equal(error.code, SESSION_CODES.CLOSED);
          assert.equal(error[BUYER_API.NEVER_SENT_FIELD], true);
        } else {
          assert.equal(eligibility.blocker, null);
          assert.equal(reply.status, 200, await reply.clone().text());
        }
        const answered = by === HOLD.owner ? 1 : restart ? 3 : 2;
        assert.equal(host.engine.attempts(), answered);
        assert.equal(deposits(), by === HOLD.owner ? 1 : 2);
      }
    },
  );

void test(
  'a close that becomes final after preflight is replaced once, and the question is answered inside its own request',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await sessionProductHost();
    t.after(host.close);
    const { ask, owner } = await buyerClient(host, request);
    const first = await ask(64);
    assert.equal(first.status, 200, await first.clone().text());
    const existing = await buyerChannel();
    assert.ok(existing?.snapshot.channelId);
    const { channelId, cumulativeAtomic } = existing.snapshot;
    const original = host.finance.observeChannel;
    host.finance.observeChannel = async (...args) => {
      const result = await original(...args);
      host.finance.settled.set(channelId, {
        channelId,
        chargedAtomic: cumulativeAtomic,
        refundedAtomic: String(
          BigInt(existing.terms.depositAtomic) - BigInt(cumulativeAtomic),
        ),
        transaction: 'syntheticConfirmedClose',
      });
      return result;
    };
    await host.restartBuyer();
    const attempts = host.engine.attempts();
    const second = await ask(64);
    assert.equal(second.status, 200, await second.clone().text());
    assert.deepEqual(host.finance.calls, ['deposit', 'deposit']);
    assert.equal(host.engine.attempts(), attempts + 1);
    const status = parseBuyerApiKeysReply(
      await (
        await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url))
      ).json(),
    ).snapshot;
    assert.equal(status.blocked, false);
    assert.equal(status.keys[0]?.reservedAtomic, '0');
  },
);

void test(
  'an increased deposit policy cannot silently renew exhausted per-response escrow for the picker or a delegated call',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await sessionProductHost(
      undefined,
      undefined,
      LONG_ANSWER,
      undefined,
      { depositAtomic: '10000', renewalBudgetAtomic: '30000' },
      '2.34',
    );
    t.after(host.close);
    const first = await buyerClient(host, request);
    const accepted = await first.ask(64);
    assert.equal(accepted.status, 200, await accepted.clone().text());
    const stored = await buyerChannel();
    assert.ok(stored && BigInt(stored.snapshot.cumulativeAtomic) > 0n);
    const path = rolePathIn(
      process.env,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerConfig,
    );
    const config = parseBuyerSelectionConfig(
      parseBuyerConfigToml(await readFile(path, 'utf8')),
    );
    assert.ok(config.session);
    config.session.depositAtomic = String(
      2n * BigInt(stored.terms.depositAtomic),
    );
    config.request.maxAtomic = stored.terms.depositAtomic;
    delete config.session.renewalBudgetAtomic;
    config.session.whenExhausted = CHANNEL_WHEN_EXHAUSTED.ASK;
    await writeFile(path, serializeBuyerConfigDocument(config));
    await host.restartBuyer();
    const { ask, owner, delegated } = await buyerClient(
      host,
      request,
      stored.terms.depositAtomic,
    );
    const policy = parseBuyerApiPolicy(
      await (
        await owner(new URL(BUYER_API.STATUS_PATH, host.buyer().url))
      ).json(),
    );
    const endpoint = new URL(
      BUYER_API.CHANNEL_ELIGIBILITY_PATH,
      host.buyer().url,
    );
    const init = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'if-match': '"' + policy.policyId + '"',
      },
      body: JSON.stringify({
        ...config.request.selection,
        nodeId: stored.terms.sellerNodeId,
        owner: stored.terms.owner,
        contextTokens: 2048,
        inputAtomicPerMtok: '1040000',
        outputAtomicPerMtok: '2433600',
        expiresAt: Date.now() + 60000,
      }),
    };
    const calls = [...host.finance.calls];
    const attempts = host.engine.attempts();
    const selected = await owner(endpoint, init);
    assert.equal(
      (await selected.json()).blocker,
      SESSION_CODES.REPLACEMENT_REQUIRED,
    );
    const forbidden = await request(endpoint, {
      ...init,
      headers: { ...init.headers, authorization: 'Bearer ' + delegated },
    });
    assert.equal(forbidden.status, 403);
    const denied = await ask(4096);
    const reply = await denied.json();
    assert.equal(reply.error?.code, SESSION_CODES.REPLACEMENT_REQUIRED);
    assert.equal(reply.error[BUYER_API.NEVER_SENT_FIELD], true);
    assert.deepEqual(host.finance.calls, calls);
    assert.equal(host.engine.attempts(), attempts);
  },
);

void test(
  'a pooled pre-dispatch status refusal releases only its own marker and allows a later request',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await sessionProductHost(undefined, '2000000');
    t.after(host.close);
    const { ask } = await buyerClient(host, request);
    assert.equal((await ask(64)).status, 200);
    const original = host.finance.observeChannel;
    let reads = 0;
    let lost = true;
    host.finance.observeChannel = async (...args) => {
      if (++reads > 1 && lost) throw new Error('Synthetic lost observation');
      return original(...args);
    };
    await host.restartBuyer();
    const attempts = host.engine.attempts();
    const calls = [...host.finance.calls];
    const refused = await ask(64);
    assert.equal(
      (await refused.json()).error?.code,
      SESSION_CODES.STATUS_UNKNOWN,
    );
    assert.equal(host.engine.attempts(), attempts);
    assert.deepEqual(host.finance.calls, calls);
    assert.ok(reads > 3);
    lost = false;
    const resumed = await ask(64);
    assert.equal(resumed.status, 200, await resumed.clone().text());
  },
);

void test(
  'a delegated key renews healthy exhausted escrow under the live limit across restart',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await sessionProductHost(
      undefined,
      undefined,
      LONG_ANSWER,
      undefined,
      { depositAtomic: '10000', renewalBudgetAtomic: '10060' },
      '2.34',
    );
    t.after(host.close);
    const { ask, owner } = await buyerClient(host, request, '50000');
    const first = await ask(64);
    assert.equal(first.status, 200, await first.clone().text());
    const initial = await buyerChannel();
    assert.ok(initial?.snapshot.channelId);
    const configPath = rolePathIn(
      process.env,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerConfig,
    );
    const original = parseBuyerSelectionConfig(
      parseBuyerConfigToml(await readFile(configPath, 'utf8')),
    );
    const changed = parseBuyerSelectionConfig(
      parseBuyerConfigToml(await readFile(configPath, 'utf8')),
    );
    assert.ok(changed.session);
    changed.session.withdrawDelaySeconds = 1800;
    await writeFile(configPath, serializeBuyerConfigDocument(changed));
    await host.restartBuyer();
    const mismatch = await ask(4096);
    const error = (await mismatch.json()).error;
    assert.equal(error.code, SESSION_CODES.BINDING);
    assert.equal(error[BUYER_API.NEVER_SENT_FIELD], true);
    assert.deepEqual(host.finance.calls, ['deposit']);
    await writeFile(configPath, serializeBuyerConfigDocument(original));
    await host.restartBuyer();
    for (const balance of [null, '0']) {
      host.finance.walletBalance(balance);
      const unready = await ask(4096);
      assert.equal(unready.ok, false);
      assert.equal(
        (await unready.json()).error.code,
        balance === null ? SESSION_CODES.STATUS_UNKNOWN : SESSION_CODES.LIMIT,
      );
      assert.deepEqual(host.finance.calls, ['deposit']);
    }
    host.finance.walletBalance('1000000');
    await host.restartBoth();
    const second = await ask(4096);
    assert.equal(second.status, 200, await second.clone().text());
    const renewed = await buyerChannel();
    assert.ok(renewed?.snapshot.channelId);
    assert.notEqual(initial.snapshot.channelId, renewed.snapshot.channelId);
    assert.equal(renewed.priorSpentAtomic, initial.snapshot.cumulativeAtomic);
    assert.equal(host.finance.calls.filter((x) => x === 'deposit').length, 2);
    const third = await ask(4096);
    assert.equal(third.status, 200, await third.clone().text());
    assert.equal(host.engine.attempts(), 3);
    assert.equal(host.finance.calls.filter((x) => x === 'deposit').length, 3);
    const calls = [...host.finance.calls];
    await host.stopBuyer();
    const smaller = parseBuyerSelectionConfig(
      parseBuyerConfigToml(await readFile(configPath, 'utf8')),
    );
    smaller.request.maxAtomic = '1000';
    await writeFile(configPath, serializeBuyerConfigDocument(smaller));
    await setBuyerWhenExhausted(process.env, {
      mode: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      budgetAtomic: '10000',
    });
    await host.restartBoth();
    const lowered = await ask(64);
    assert.equal(lowered.status, 200, await lowered.clone().text());
    assert.equal(host.engine.attempts(), 4);
    const status = parseBuyerApiKeysReply(
      await (
        await owner(new URL(BUYER_API_KEYS.PATH, host.buyer().url))
      ).json(),
    ).snapshot;
    assert.equal(status.blocked, false);
    assert.equal(status.keys[0]?.reservedAtomic, '0');
    assert.deepEqual(host.finance.calls, calls);
    await host.stopBuyer();
    await setBuyerWhenExhausted(process.env, {
      mode: CHANNEL_WHEN_EXHAUSTED.ASK,
    });
    await host.restartBoth();
    const remaining = await ask(64);
    assert.equal(remaining.status, 200, await remaining.clone().text());
    assert.equal(host.engine.attempts(), 5);
    assert.deepEqual(host.finance.calls, calls);
  },
);

void test(
  'a question whose quote expires during confirmed close is quoted again and answered on the unfunded replacement',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const realNow = Date.now;
    let offset = 0;
    t.mock.method(Date, 'now', () => realNow() + offset);
    const host = await sessionProductHost(
      undefined,
      undefined,
      LONG_ANSWER,
      undefined,
      { depositAtomic: '10000', renewalBudgetAtomic: '30000' },
      '2.34',
    );
    t.after(host.close);
    const { ask } = await buyerClient(host, request, '50000');
    const first = await ask(64);
    assert.equal(first.status, 200, await first.clone().text());
    const recordSettlement = host.finance.settled.set.bind(
      host.finance.settled,
    );
    t.mock.method(
      host.finance.settled,
      'set',
      (...args: Parameters<typeof recordSettlement>) => {
        offset = 60000;
        return recordSettlement(...args);
      },
    );
    const requoted = await ask(4096);
    assert.equal(requoted.status, 200, await requoted.clone().text());
    assert.equal(offset, 60000);
    assert.equal(host.engine.attempts(), 2);
    assert.deepEqual(host.finance.calls, ['deposit', 'refund', 'deposit']);
    const next = await ask(64);
    assert.equal(next.status, 200, await next.clone().text());
    assert.equal(host.engine.attempts(), 3);
    assert.deepEqual(host.finance.calls, ['deposit', 'refund', 'deposit']);
  },
);
