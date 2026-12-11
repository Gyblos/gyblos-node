// Sidecar lifecycle uses synthetic ports; no configuration, wallets or endpoints are opened.
import assert from 'node:assert/strict';
import test from 'node:test';

import { runBuyerSidecar } from '@gyblos/buyer/desktop-service';
import {
  BUYER_SIDECAR,
  parseChannelCloseReply,
} from '@gyblos/protocol/buyer-api';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

void test('buyer sidecar sends credentials only through its private ready port and drains on stop', async () => {
  const messages: unknown[] = [];
  let receive = (_event: { data: unknown }) => {};
  let closed = 0;
  let exit: number | undefined;
  const port = {
    on: (_event: 'message', listener: typeof receive) => {
      receive = listener;
    },
    postMessage: (message: unknown) => {
      messages.push(message);
      receive({ data: BUYER_SIDECAR.STOP });
    },
  };
  await runBuyerSidecar(
    port,
    async () => ({
      url: 'http://127.0.0.1:8090/v1/chat/completions',
      close: async () => {
        closed++;
      },
    }),
    async () => 'synthetic-bearer',
    (code) => {
      exit = code;
    },
  );
  assert.deepEqual(messages, [
    {
      kind: BUYER_SIDECAR.READY,
      url: 'http://127.0.0.1:8090/v1/chat/completions',
      token: 'synthetic-bearer',
    },
  ]);
  assert.equal(closed, 1);
  assert.equal(exit, 0);
});
void test('buyer sidecar never exposes credentials when stopped during startup', async () => {
  const messages: unknown[] = [];
  let receive = (_event: { data: unknown }) => {};
  let closed = 0;
  await runBuyerSidecar(
    {
      on: (_event, listener) => {
        receive = listener;
      },
      postMessage: (message) => {
        messages.push(message);
      },
    },
    async () => {
      receive({ data: BUYER_SIDECAR.STOP });
      return {
        url: 'http://127.0.0.1:8090/v1/chat/completions',
        close: async () => {
          closed++;
        },
      };
    },
    async () => {
      throw new Error('token must not be read');
    },
    () => {},
  );
  assert.deepEqual(messages, []);
  assert.equal(closed, 1);
});
void test('buyer sidecar failure reports only a static error', async () => {
  const messages: unknown[] = [];
  let exit: number | undefined;
  await runBuyerSidecar(
    {
      on: () => {},
      postMessage: (message) => {
        messages.push(message);
      },
    },
    async () => {
      throw new Error('private-token-or-path');
    },
    async () => 'not-used',
    (code) => {
      exit = code;
    },
  );
  assert.deepEqual(messages, [{ kind: BUYER_SIDECAR.ERROR }]);
  assert.equal(exit, 1);
});

for (const reason of [
  BUYER_SIDECAR.SESSION_REQUIRED,
  BUYER_SIDECAR.DEPOSIT_MINIMUM,
])
  void test(`desktop buyer reports ${reason} without forwarding exception text`, async () => {
    const messages: unknown[] = [];
    const error = Object.assign(new Error('private fixture'), {
      reason,
    });
    await runBuyerSidecar(
      { on() {}, postMessage: (message) => messages.push(message) },
      async () => {
        throw error;
      },
      async () => assert.fail('No credential should be requested'),
      (code) => assert.equal(code, 1),
    );
    assert.deepEqual(messages, [{ kind: reason }]);
  });

void test('changing the renewal policy waits for an idle buyer before closing its listener', async () => {
  const messages: unknown[] = [];
  let receive = (_event: { data: unknown }) => {};
  let idle = false;
  const finished = runBuyerSidecar(
    {
      on: (_event, listener) => {
        receive = listener;
      },
      postMessage: (message) => {
        messages.push(message);
      },
    },
    async () => ({
      url: 'synthetic',
      pauseWhenIdle: () => idle,
      close: async () => {},
    }),
    async () => 'synthetic',
    () => {},
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    receive({ data: BUYER_SIDECAR.STOP_IF_IDLE });
    assert.deepEqual(messages.at(-1), { kind: BUYER_SIDECAR.BUSY });
    idle = true;
    receive({ data: BUYER_SIDECAR.STOP_IF_IDLE });
    assert.deepEqual(messages.at(-1), { kind: BUYER_SIDECAR.IDLE });
  } finally {
    receive({ data: BUYER_SIDECAR.STOP });
    await finished;
  }
});

const CHANNEL = '4a1MyY9afvdYYH3Ybqb82aNyYyH3D53zM4RcRVHzxjGf';

void test('the sidecar closes one channel through the running buyer and replies with only its outcome', async () => {
  const messages: unknown[] = [];
  let receive = (_event: { data: unknown }) => {};
  const closes: string[] = [];
  let outcome: 'settled' | 'silent' | 'busy' | 'leak' = 'settled';
  const nodeId = 'ab'.repeat(32);
  const finished = runBuyerSidecar(
    {
      on: (_event, listener) => {
        receive = listener;
      },
      postMessage: (message) => {
        messages.push(message);
      },
    },
    async () => ({
      url: 'synthetic',
      close: async () => {},
      async closeChannel(id: string) {
        closes.push(id);
        if (outcome === 'busy') sessionFail(SESSION_CODES.BUSY);
        if (outcome === 'leak') throw new Error('private-canary');
        return outcome === 'settled'
          ? {
              channelId: CHANNEL,
              settlement: { chargedAtomic: '250000', refundedAtomic: '750000' },
            }
          : { channelId: CHANNEL };
      },
    }),
    async () => 'synthetic',
    () => {},
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  const close = async (id: string, node: unknown = nodeId) => {
    receive({ data: { kind: BUYER_SIDECAR.CLOSE_CHANNEL, id, nodeId: node } });
    await new Promise<void>((resolve) => setImmediate(resolve));
    return messages.at(-1);
  };
  try {
    assert.deepEqual(await close('r1'), {
      kind: BUYER_SIDECAR.CHANNEL_CLOSED,
      id: 'r1',
      channelId: CHANNEL,
      settlement: { chargedAtomic: '250000', refundedAtomic: '750000' },
    });
    outcome = 'silent';
    assert.deepEqual(await close('r2'), {
      kind: BUYER_SIDECAR.CHANNEL_CLOSED,
      id: 'r2',
      channelId: CHANNEL,
      settlement: null,
    });
    outcome = 'busy';
    assert.deepEqual(await close('r3'), {
      kind: BUYER_SIDECAR.CHANNEL_CLOSED,
      id: 'r3',
      code: SESSION_CODES.BUSY,
    });
    outcome = 'leak';
    const leaked = await close('r4');
    assert.deepEqual(leaked, {
      kind: BUYER_SIDECAR.CHANNEL_CLOSED,
      id: 'r4',
      code: SESSION_CODES.UNAVAILABLE,
    });
    assert.doesNotMatch(JSON.stringify(leaked), /private-canary/);
    const before = messages.length;
    await close('r5', 'not-a-node-id');
    assert.equal(messages.length, before);
    assert.deepEqual(closes, [nodeId, nodeId, nodeId, nodeId]);
  } finally {
    receive({ data: BUYER_SIDECAR.STOP });
    await finished;
  }
});

void test('a channel close reply parses only its own well-formed outcome', () => {
  const settled = {
    kind: BUYER_SIDECAR.CHANNEL_CLOSED,
    id: 'r1',
    channelId: CHANNEL,
    settlement: { chargedAtomic: '250000', refundedAtomic: '750000' },
  };
  assert.deepEqual(parseChannelCloseReply(settled, 'r1'), {
    channelId: CHANNEL,
    settlement: { chargedAtomic: '250000', refundedAtomic: '750000' },
  });
  assert.equal(parseChannelCloseReply(settled, 'other'), undefined);
  assert.deepEqual(
    parseChannelCloseReply({ ...settled, settlement: null }, 'r1'),
    { channelId: CHANNEL, settlement: null },
  );
  assert.deepEqual(
    parseChannelCloseReply(
      {
        kind: BUYER_SIDECAR.CHANNEL_CLOSED,
        id: 'r1',
        code: SESSION_CODES.BUSY,
      },
      'r1',
    ),
    { code: SESSION_CODES.BUSY },
  );
  for (const other of [
    null,
    'buyer-stop',
    { ...settled, kind: BUYER_SIDECAR.READY },
  ])
    assert.equal(parseChannelCloseReply(other, 'r1'), undefined);
  for (const bad of [
    { ...settled, settlement: { chargedAtomic: '-1', refundedAtomic: '0' } },
    { ...settled, extra: true },
    { kind: BUYER_SIDECAR.CHANNEL_CLOSED, id: 'r1', code: 'anything' },
  ])
    assert.equal(parseChannelCloseReply(bad, 'r1'), null);
});

void test('a stop requested while a channel close runs is refused until the close replies', async () => {
  const messages: unknown[] = [];
  let receive = (_event: { data: unknown }) => {};
  let settle = () => {};
  let closed = 0;
  const finished = runBuyerSidecar(
    {
      on: (_event, listener) => {
        receive = listener;
      },
      postMessage: (message) => {
        messages.push(message);
      },
    },
    async () => ({
      url: 'synthetic',
      pauseWhenIdle: () => true,
      close: async () => {
        closed++;
      },
      closeChannel: () =>
        new Promise<{ channelId: string }>((resolve) => {
          settle = () => resolve({ channelId: CHANNEL });
        }),
    }),
    async () => 'synthetic',
    () => {},
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    receive({
      data: {
        kind: BUYER_SIDECAR.CLOSE_CHANNEL,
        id: 'r1',
        nodeId: 'ab'.repeat(32),
      },
    });
    receive({ data: BUYER_SIDECAR.STOP_IF_IDLE });
    assert.deepEqual(messages.at(-1), { kind: BUYER_SIDECAR.BUSY });
    assert.equal(closed, 0);
    settle();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.deepEqual(messages.at(-1), {
      kind: BUYER_SIDECAR.CHANNEL_CLOSED,
      id: 'r1',
      channelId: CHANNEL,
      settlement: null,
    });
    receive({ data: BUYER_SIDECAR.STOP_IF_IDLE });
    assert.deepEqual(messages.at(-1), { kind: BUYER_SIDECAR.IDLE });
  } finally {
    receive({ data: BUYER_SIDECAR.STOP });
    await finished;
  }
});

void test('the sidecar reports a channel that is still opening as its own refusal', async () => {
  const messages: unknown[] = [];
  let receive = (_event: { data: unknown }) => {};
  const finished = runBuyerSidecar(
    {
      on: (_event, listener) => {
        receive = listener;
      },
      postMessage: (message) => {
        messages.push(message);
      },
    },
    async () => ({
      url: 'synthetic',
      close: async () => {},
      closeChannel: async () => sessionFail(SESSION_CODES.OPENING_PENDING),
    }),
    async () => 'synthetic',
    () => {},
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  try {
    receive({
      data: {
        kind: BUYER_SIDECAR.CLOSE_CHANNEL,
        id: 'r1',
        nodeId: 'ab'.repeat(32),
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const reply = messages.at(-1);
    assert.deepEqual(reply, {
      kind: BUYER_SIDECAR.CHANNEL_CLOSED,
      id: 'r1',
      code: SESSION_CODES.OPENING_PENDING,
    });
    assert.deepEqual(parseChannelCloseReply(reply, 'r1'), {
      code: SESSION_CODES.OPENING_PENDING,
    });
  } finally {
    receive({ data: BUYER_SIDECAR.STOP });
    await finished;
  }
});
