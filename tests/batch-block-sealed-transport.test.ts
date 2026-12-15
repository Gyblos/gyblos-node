import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BatchChannelError } from '@gyblos/protocol/batch-channel';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { blockTransportFixture as fixture } from './support/batch-block-transport';

void test('the final block is revealed only after its sealed claim is signed and acknowledged', async (t) => {
  const f = await fixture(t);
  await f.execute();
  assert.deepEqual(f.events, [
    'verify:a ',
    'approve:0',
    'delta:a ',
    'claim:3',
    'approve:1',
    'verify:final',
    'delta:b',
  ]);
});
void test('a buyer that refuses the sealed claim receives nothing of the final block', async (t) => {
  const f = await fixture(t);
  f.approve(async (intent) => {
    if (intent.index === 1) throw new Error('synthetic refusal');
  });
  await assert.rejects(f.execute());
  assert.deepEqual(f.events, [
    'verify:a ',
    'approve:0',
    'delta:a ',
    'claim:3',
    'approve:1',
  ]);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, f.charge(1));
  assert.equal(f.f.seller().snapshot().cumulativeAtomic, f.charge(1));
});
void test('a seller that overstates the sealed final usage is paid and then fails as unverified', async (t) => {
  const f = await fixture(t);
  f.forge((value) => {
    if (!value.terminal) return value;
    const usage = { inputTokens: 2, outputTokens: 4 };
    const amount = f.charge(4);
    return {
      ...value,
      usage,
      bill: { ...value.bill, chargedAtomic: amount, cumulativeAtomic: amount },
      terminal: { ...value.terminal, usage },
    };
  });
  await assert.rejects(f.execute(), { code: SESSION_CODES.UNVERIFIED });
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, f.charge(4));
  assert.equal(f.f.buyer.snapshot().reservedAtomic, '0');
  assert.ok(!f.events.includes('delta:b'));
});

void test('a first sealed claim at the request output ceiling is refused before approval', async (t) => {
  const f = await fixture(t, 1);
  let approvals = 0;
  f.approve(async () => {
    approvals++;
  });
  f.forge((value) => {
    if (!value.terminal) return value;
    const usage = { inputTokens: 2, outputTokens: 10 };
    const amount = f.charge(10);
    return {
      ...value,
      usage,
      bill: { ...value.bill, chargedAtomic: amount, cumulativeAtomic: amount },
      terminal: { ...value.terminal, usage },
    };
  });
  const error = await f.execute().then(
    () => undefined,
    (failure: unknown) => failure,
  );
  assert.ok(error instanceof BatchChannelError);
  assert.equal(approvals, 0);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
  assert.equal(error.code, SESSION_CODES.LIMIT);
});

void test('a tool-enabled first sealed claim at the request output ceiling is refused before approval', async (t) => {
  const f = await fixture(t, 1, {
    messages: [{ role: FREE_CHAT_ROLES.USER, content: 'synthetic input' }],
    maxTokens: 10,
    tools: [{ name: 'get_time', parameters: '{"type":"object"}' }],
  });
  let approvals = 0;
  f.approve(async () => {
    approvals++;
  });
  f.forge((value) => {
    if (!value.terminal) return value;
    const usage = { inputTokens: 2, outputTokens: 10 };
    const amount = f.charge(10);
    return {
      ...value,
      usage,
      bill: { ...value.bill, chargedAtomic: amount, cumulativeAtomic: amount },
      terminal: { ...value.terminal, usage },
    };
  });
  const error = await f.execute().then(
    () => undefined,
    (failure: unknown) => failure,
  );
  assert.ok(error instanceof BatchChannelError);
  assert.equal(approvals, 0);
  assert.equal(f.f.buyer.snapshot().cumulativeAtomic, '0');
  assert.equal(error.code, SESSION_CODES.LIMIT);
});
