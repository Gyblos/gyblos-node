import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_SELECTION } from '@gyblos/buyer/constants';
import { SellerRefusal } from '@gyblos/buyer/control';
import { selectVerifiedBuyerQuote } from '@gyblos/buyer/selection';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

import { selectionFixture } from './support/buyer-selection';

type Code = (typeof CONTROL_CODES)[keyof typeof CONTROL_CODES];
type Method = 'getCatalog' | 'getPresence' | 'requestOffer';
const [first, second, third] = BUYER_SELECTION.renewalWaitsMs;

async function market(t: test.TestContext, free = false) {
  const held = await selectionFixture(free);
  const other = await selectionFixture(free);
  t.after(() => Promise.all([held.wire.close(), other.wire.close()]));
  const heldId = held.catalog.nodeId;
  const pauses: number[] = [];
  const asked: string[] = [];
  let refusal: { code: Code; method: Method } | undefined;
  let answersAfter = Infinity;
  let otherLeft = false;
  let slowMs = 0;
  const stats = new Map(held.dependencies.stats);
  const connect = async ({ nodeId }: { nodeId: string }) => {
    asked.push(nodeId === heldId ? 'held' : 'other');
    if (nodeId !== heldId) {
      if (otherLeft) throw new SellerRefusal(CONTROL_CODES.EXPIRED);
      return other.client;
    }
    const { client } = held;
    const refuses = (method: Method) => {
      if (refusal?.method === method && pauses.length < answersAfter)
        throw new SellerRefusal(refusal.code);
    };
    const ask = <Args extends unknown[], Result>(
      method: Method,
      read: (...args: Args) => Promise<Result>,
    ) => {
      return async (...args: Args) => {
        if (slowMs && method === 'getCatalog') await delay(slowMs);
        refuses(method);
        return read(...args);
      };
    };
    return {
      getCatalog: ask('getCatalog', client.getCatalog.bind(client)),
      getPresence: ask('getPresence', client.getPresence.bind(client)),
      requestOffer: ask('requestOffer', client.requestOffer.bind(client)),
      close: client.close.bind(client),
    };
  };
  const select = async (change: Partial<BuyerSelectionConfig> = {}) => {
    const result = await selectVerifiedBuyerQuote(
      {
        ...held.config,
        sellers: [...held.config.sellers, ...other.config.sellers],
        previousSeller: heldId,
        ...change,
      },
      {
        ...held.dependencies,
        stats,
        connect,
        pause: async (ms) => {
          pauses.push(ms);
          if (slowMs) await delay(ms);
        },
      },
    );
    if (!result.ok) return result.code;
    return result.winner.candidate.nodeId === heldId ? 'held' : 'other';
  };
  return {
    select,
    request: held.config.request,
    pauses,
    asked,
    setAside: () => stats.get(heldId)?.cooldownUntil != null,
    answersIn: (ms: number) => {
      slowMs = ms;
    },
    otherLeaves: () => {
      otherLeft = true;
    },
    refuse(code: Code, method: Method, waits = Infinity) {
      refusal = { code, method };
      answersAfter = waits;
    },
  };
}

for (const { code, method } of [
  { code: CONTROL_CODES.BUSY, method: 'getCatalog' },
  { code: CONTROL_CODES.BUSY, method: 'requestOffer' },
  { code: CONTROL_CODES.STALE, method: 'getCatalog' },
  { code: CONTROL_CODES.STALE, method: 'getPresence' },
  { code: CONTROL_CODES.STALE, method: 'requestOffer' },
] as const)
  void test(`the seller that holds the channel is asked again before another is paid: ${code} at ${method}`, async (t) => {
    const host = await market(t);
    host.refuse(code, method, 3);
    assert.equal(await host.select(), 'held');
    assert.deepEqual(host.pauses, [first, second, third]);
  });

for (const code of [CONTROL_CODES.BUSY, CONTROL_CODES.STALE])
  void test(`a seller that keeps answering ${code} is left after three short waits, and the next question does not wait`, async (t) => {
    const host = await market(t);
    host.refuse(code, 'getCatalog');
    assert.equal(await host.select(), 'other');
    assert.deepEqual(host.pauses, [first, second, third]);
    assert.equal(host.asked.filter((who) => who === 'other').length, 1);
    assert.equal(host.setAside(), true);
    assert.equal(await host.select(), 'other');
    assert.equal(host.pauses.length, 3);
  });

void test('a busy seller that takes long to say so cannot hold a question', async (t) => {
  const host = await market(t);
  host.answersIn(2_500);
  host.refuse(CONTROL_CODES.BUSY, 'requestOffer');
  const began = performance.now();
  assert.equal(await host.select(), 'other');
  const first = 3_000;
  const waited = 6_000;
  const margin = 1_000;
  assert.ok(performance.now() - began < first + waited + margin);
  assert.equal(host.setAside(), true);
});

void test('a busy seller of a free conversation is set aside as before', async (t) => {
  const host = await market(t, true);
  assert.equal(host.request.maxAtomic, '0');
  host.refuse(CONTROL_CODES.BUSY, 'requestOffer');
  assert.equal(await host.select(), 'other');
  assert.deepEqual(host.pauses, []);
  assert.equal(host.setAside(), true);
});

void test('a busy channel seller is waited for when nobody else can answer', async (t) => {
  const host = await market(t);
  host.otherLeaves();
  host.refuse(CONTROL_CODES.BUSY, 'getCatalog', 1);
  assert.equal(await host.select(), 'held');
  assert.deepEqual(host.pauses, [first]);
});

void test('a channel seller that failed for another reason is not waited for', async (t) => {
  const host = await market(t);
  host.refuse(CONTROL_CODES.INTERNAL, 'getCatalog');
  assert.equal(await host.select(), 'other');
  assert.deepEqual(host.pauses, []);
});

void test('asking a channel seller again does not lift the price limits', async (t) => {
  const host = await market(t);
  host.refuse(CONTROL_CODES.BUSY, 'getCatalog', 1);
  const low = { inputAtomicPerMtok: '0', outputAtomicPerMtok: '0' };
  const result = await host.select({
    request: { ...host.request, priceCeilings: low },
  });
  assert.notEqual(result, 'held');
  assert.notEqual(result, 'other');
  assert.deepEqual(host.pauses, [first]);
});

void test('a busy seller without a channel is not waited for', async (t) => {
  const host = await market(t);
  host.refuse(CONTROL_CODES.BUSY, 'getCatalog', 1);
  assert.equal(await host.select({ previousSeller: undefined }), 'other');
  assert.deepEqual(host.pauses, []);
});
