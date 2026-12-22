import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  checkAfterAnswer,
  observeReusing,
  openReuseWindow,
} from '@gyblos/buyer/channel-observer';
import { createChannelRefresh } from '@gyblos/buyer/channel-refresh';
import { BUYER_CHANNEL_OBSERVATION } from '@gyblos/buyer/constants';
import { TIMEOUTS } from '@gyblos/config';
import { SESSION_STATES } from '@gyblos/protocol/payment-session';

const { backgroundMs, idleMs, refreshMs, staleMs } = BUYER_CHANNEL_OBSERVATION;
const STEP_MS = 1_000;
const PAUSE_MS = 180_000;
const SLOT_MS = 400;
const signal = new AbortController().signal;
const settled = () => new Promise((resolve) => setImmediate(resolve));

function rig(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  const reads = openReuseWindow({ monotonic: () => now, wall: () => now });
  const refresh = createChannelRefresh(reads);
  t.after(() => refresh.close());
  const slot = () => BigInt(Math.floor(now / SLOT_MS)) + 1n;
  const chain = {
    slot,
    refreshes: 0,
    single: async (): Promise<bigint | undefined> => chain.slot(),
  };
  const pass = async (ms: number) => {
    for (const end = now + ms; now < end;) {
      now += STEP_MS;
      t.mock.timers.tick(STEP_MS);
      await settled();
    }
  };
  const answered = async (key = 'channel') => {
    await checkAfterAnswer(
      reads,
      key,
      { unchanged: () => chain.single() },
      'id',
      signal,
    );
    refresh.used(key, async () => {
      chain.refreshes += 1;
      return chain.single();
    });
  };
  const open = async (key = 'channel') => {
    reads.settle(key, reads.begin(key), true);
    await answered(key);
  };
  const ask = async () => {
    let waited = 0;
    let background = 0;
    let asking = true;
    const state = await observeReusing(
      reads,
      'channel',
      {
        reused: async () => SESSION_STATES.OPEN,
        status: async () => {
          if (asking && !reads.fresh('channel')) waited += 1;
          else background += 1;
          return SESSION_STATES.OPEN;
        },
      },
      'id',
      signal,
    );
    asking = false;
    await settled();
    assert.equal(state, SESSION_STATES.OPEN);
    return { waited, background };
  };
  const sleep = (ms: number) => {
    now += ms;
  };
  return { reads, refresh, chain, pass, answered, open, ask, sleep };
}

void test('a refresh that uses its whole RPC timeout still ends inside the reuse window', () => {
  assert.ok(refreshMs + TIMEOUTS.rpc <= staleMs);
});

void test('a question after a three-minute pause waits for no chain read, and still starts the full background check', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  await buyer.pass(PAUSE_MS);
  assert.equal(buyer.chain.refreshes, Math.floor(PAUSE_MS / refreshMs));
  assert.deepEqual(await buyer.ask(), { waited: 0, background: 1 });
});

void test('a refresh does not postpone the full background check, which is due fifteen seconds after the last full read', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  await buyer.pass(refreshMs + STEP_MS);
  assert.equal(buyer.chain.refreshes, 1);
  assert.ok(STEP_MS < backgroundMs);
  assert.deepEqual(await buyer.ask(), { waited: 0, background: 1 });
});

void test('a question after the idle stop runs the full check first, and nothing reads the chain in between', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  await buyer.pass(idleMs + staleMs);
  const { refreshes } = buyer.chain;
  assert.ok(refreshes <= idleMs / refreshMs);
  await buyer.pass(idleMs);
  assert.equal(buyer.chain.refreshes, refreshes);
  assert.deepEqual(await buyer.ask(), { waited: 1, background: 0 });
});

void test('each paid answer starts the idle time again', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  await buyer.pass(idleMs - refreshMs);
  await buyer.answered();
  await buyer.pass(idleMs - refreshMs);
  assert.deepEqual(await buyer.ask(), { waited: 0, background: 1 });
});

void test('a refresh that fails or finds the channel changed closes the window and stops', async (t) => {
  for (const [name, single] of [
    ['changed', async () => undefined],
    ['fails', async () => Promise.reject(new Error('rpc unavailable'))],
  ] as const) {
    await t.test(name, async (each) => {
      const buyer = rig(each);
      await buyer.open();
      buyer.chain.single = single;
      await buyer.pass(refreshMs);
      assert.equal(buyer.reads.fresh('channel'), false);
      await buyer.pass(PAUSE_MS);
      assert.equal(buyer.chain.refreshes, 1);
      assert.deepEqual(await buyer.ask(), { waited: 1, background: 0 });
    });
  }
});

void test('a node that keeps answering from the same or an older slot does not extend the window', async (t) => {
  for (const behind of [0n, 5n]) {
    await t.test(`${behind} slots behind`, async (each) => {
      const buyer = rig(each);
      buyer.chain.slot = () => 100n;
      await buyer.open();
      buyer.chain.slot = () => 100n - behind;
      await buyer.pass(refreshMs);
      assert.equal(buyer.chain.refreshes, 1);
      assert.equal(buyer.reads.fresh('channel'), true);
      await buyer.pass(staleMs - refreshMs);
      assert.equal(buyer.reads.fresh('channel'), false);
      await buyer.pass(PAUSE_MS);
      assert.equal(buyer.chain.refreshes, 1);
    });
  }
});

void test('a node that stalls after a refresh stops extending the window', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  await buyer.pass(refreshMs);
  const stalled = buyer.chain.slot();
  buyer.chain.slot = () => stalled;
  await buyer.pass(staleMs);
  assert.equal(buyer.chain.refreshes, 2);
  assert.equal(buyer.reads.fresh('channel'), false);
});

void test('a refresh never opens a window that expired during a sleep', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  buyer.sleep(staleMs);
  await buyer.pass(PAUSE_MS);
  assert.equal(buyer.chain.refreshes, 0);
  assert.deepEqual(await buyer.ask(), { waited: 1, background: 0 });
});

void test('a refresh that answers after its window expired or closed does not bring it back', async (t) => {
  for (const [name, lose] of [
    [
      'expired',
      (buyer: ReturnType<typeof rig>) => buyer.sleep(staleMs - refreshMs),
    ],
    [
      'closed',
      (buyer: ReturnType<typeof rig>) => buyer.reads.invalidate('channel'),
    ],
    [
      'replaced by a check still running',
      (buyer: ReturnType<typeof rig>) => void buyer.reads.begin('channel'),
    ],
  ] as const) {
    await t.test(name, async (each) => {
      const buyer = rig(each);
      await buyer.open();
      let answer = () => {};
      buyer.chain.single = () =>
        new Promise((resolve) => {
          answer = () => resolve(1_000_000n);
        });
      await buyer.pass(refreshMs);
      assert.equal(buyer.chain.refreshes, 1);
      lose(buyer);
      answer();
      await settled();
      assert.equal(buyer.reads.fresh('channel'), false);
    });
  }
});

void test('a refresh extends the window from the time its read started', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  let answer = () => {};
  buyer.chain.single = () =>
    new Promise((resolve) => {
      answer = () => resolve(1_000_000n);
    });
  await buyer.pass(refreshMs);
  buyer.sleep(TIMEOUTS.rpc - STEP_MS);
  answer();
  await settled();
  buyer.sleep(staleMs - TIMEOUTS.rpc);
  assert.equal(buyer.reads.fresh('channel'), true);
  buyer.sleep(STEP_MS);
  assert.equal(buyer.reads.fresh('channel'), false);
});

void test('a refresh that answers after a later full check does not shorten the window that check restarted', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  let answer = () => {};
  buyer.chain.single = () =>
    new Promise((resolve) => {
      answer = () => resolve(1_000_000n);
    });
  await buyer.pass(refreshMs);
  buyer.sleep(STEP_MS * 5);
  assert.deepEqual(await buyer.ask(), { waited: 0, background: 1 });
  answer();
  await settled();
  buyer.sleep(staleMs - STEP_MS);
  assert.equal(buyer.reads.fresh('channel'), true);
});

void test('one channel that closes does not stop the refresh of another', async (t) => {
  const buyer = rig(t);
  await buyer.open('first');
  await buyer.open('second');
  buyer.reads.invalidate('first');
  await buyer.pass(PAUSE_MS);
  assert.equal(buyer.reads.fresh('first'), false);
  assert.equal(buyer.reads.fresh('second'), true);
  assert.equal(buyer.chain.refreshes, Math.floor(PAUSE_MS / refreshMs));
});

void test('closing the buyer cancels the refresh in flight and starts no other', async (t) => {
  const buyer = rig(t);
  await buyer.open();
  let cancelled = false;
  let started = 0;
  const check = (closing: AbortSignal) => {
    started += 1;
    return new Promise<undefined>((resolve) =>
      closing.addEventListener('abort', () => {
        cancelled = true;
        resolve(undefined);
      }),
    );
  };
  buyer.refresh.used('channel', check);
  await buyer.pass(refreshMs);
  assert.equal(started, 1);
  buyer.refresh.close();
  assert.equal(cancelled, true);
  buyer.refresh.used('channel', check);
  await buyer.pass(PAUSE_MS);
  assert.equal(started, 1);
});
