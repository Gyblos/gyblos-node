import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { runBuyerRecovery } from '@gyblos/buyer/desktop-service';
import { desktopRecoveryPaths } from '@gyblos/config/home-desktop';
import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { RECOVERY_CODES } from '@gyblos/desktop/recovery-constants';
import { recoveryHandlers } from '@gyblos/desktop/recovery-handlers';
import { recoveryIntentStore } from '@gyblos/desktop/recovery-intents';
import {
  parseRecoveryChannels,
  RECOVERY_STATE,
} from '@gyblos/desktop/recovery-model';
import { recoveryRows } from '@gyblos/desktop/recovery-rows';
import { recoveryRunner } from '@gyblos/desktop/recovery-runner';
import { X402Budget } from '@gyblos/desktop/x402-budget';
import { automaticBuyer } from '@gyblos/desktop/x402-startup';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import { BUYER_SIDECAR } from '@gyblos/protocol/buyer-api';

import { devnetClient } from './support/desktop-network';

const channelId = 'So11111111111111111111111111111111111111112';
const other = 'SysvarRent111111111111111111111111111111111';
const seller = 'Vote111111111111111111111111111111111111111';
const payer = '11111111111111111111111111111111';
const signature =
  '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
const NOW = 1_800_000_000_000;

function source(overrides: Record<string, unknown> = {}) {
  return {
    channelId,
    seller,
    sellerNodeId: '12'.repeat(32),
    depositAtomic: '1000000',
    spentAtomic: '250000',
    open: true,
    graceSeconds: 3600,
    expiresAt: NOW + 3_600_000,
    ...overrides,
  };
}
async function profile() {
  return mkdtemp(join(tmpdir(), 'desktop-recovery-'));
}

void test('an expired open channel is listed for recovery even while its seller is still listed', () => {
  const listed = new Set(['12'.repeat(32)]);
  const read = (expiresAt: number) =>
    recoveryRows({
      channels: [source({ expiresAt })],
      listed,
      intents: {},
      solLamports: '4000',
      now: NOW,
    });
  assert.deepEqual(read(NOW + 1), []);
  assert.deepEqual(
    read(NOW).map((row) => [row.channelId, row.state, row.returnAtomic]),
    [[channelId, RECOVERY_STATE.GONE, '750000']],
  );
});

void test('an open channel whose seller left the verified catalog is listed as gone with what returns', () => {
  const rows = recoveryRows({
    channels: [
      source(),
      source({ channelId: other, sellerNodeId: '34'.repeat(32) }),
    ],
    listed: new Set(['34'.repeat(32)]),
    intents: {},
    solLamports: '4000',
    now: NOW,
  });
  assert.deepEqual(rows, [
    {
      channelId,
      seller,
      depositAtomic: '1000000',
      spentAtomic: '250000',
      returnAtomic: '750000',
      state: RECOVERY_STATE.GONE,
      graceSeconds: 3600,
      feeLamports: '10000',
      solLamports: '4000',
      resumesAfterRestart: false,
    },
  ]);
  assert.deepEqual(parseRecoveryChannels(rows), rows);
  assert.deepEqual(
    recoveryRows({
      channels: [source()],
      listed: null,
      intents: {},
      solLamports: null,
      now: NOW,
    }),
    [],
  );
  assert.deepEqual(
    recoveryRows({
      channels: [source({ spentAtomic: '1000000' })],
      listed: new Set(),
      intents: {},
      solLamports: null,
      now: NOW,
    }),
    [],
  );
});

void test('a started withdraw waits, then is done, and only an unfinished one resumes after restart', () => {
  const waiting = recoveryRows({
    channels: [source({ seller })],
    listed: new Set(['12'.repeat(32)]),
    intents: {
      [channelId]: { startedAt: NOW, readyAt: NOW + 60_000, requested: true },
    },
    solLamports: null,
    now: NOW,
  });
  assert.equal(waiting[0]?.state, RECOVERY_STATE.WAITING);
  assert.equal(waiting[0]?.readyAt, NOW + 60_000);
  assert.equal(waiting[0]?.feeLamports, '5000');
  assert.equal(waiting[0]?.resumesAfterRestart, true);
  const done = recoveryRows({
    channels: [source({ open: false })],
    listed: null,
    intents: { [channelId]: { startedAt: NOW, signature } },
    solLamports: null,
    now: NOW,
  });
  assert.equal(done[0]?.state, RECOVERY_STATE.DONE);
  assert.equal(done[0]?.signature, signature);
  assert.equal(done[0]?.feeLamports, '0');
  assert.equal(done[0]?.resumesAfterRestart, false);
  assert.deepEqual(parseRecoveryChannels([...waiting, ...done]), [
    ...waiting,
    ...done,
  ]);
});

void test('withdraw intents persist privately and anything malformed is refused', async () => {
  const home = await profile();
  const intents = recoveryIntentStore(home, async () => new Set([channelId]));
  assert.deepEqual(await intents.read(), {});
  await intents.update(channelId, { startedAt: NOW });
  await intents.update(channelId, { startedAt: NOW, signature, done: true });
  assert.deepEqual(await intents.read(), {
    [channelId]: { startedAt: NOW, signature, done: true },
  });
  assert.equal(
    desktopRecoveryPaths(home).state,
    join(home, 'desktop-recovery-v1.json'),
  );
  await writeFile(
    desktopRecoveryPaths(home).state,
    JSON.stringify({ [channelId]: { startedAt: NOW, extra: 1 } }),
  );
  await assert.rejects(intents.read());
});

void test('the runner records the intent before each step and schedules the next one', async () => {
  const home = await profile();
  const intents = recoveryIntentStore(home, async () => new Set([channelId]));
  const scheduled: number[] = [];
  const seen: unknown[] = [];
  const results: unknown[] = [
    {
      channelId,
      step: WITHDRAW_STEPS.CLOSE_REQUESTED,
      transaction: signature,
      retryAfterSeconds: 3605,
      settlement: null,
    },
    {
      channelId,
      step: WITHDRAW_STEPS.DISTRIBUTED,
      transaction: null,
      retryAfterSeconds: null,
      settlement: { transaction: signature },
    },
  ];
  const runner = recoveryRunner({
    intents,
    async step(id, key) {
      seen.push([id, key, await intents.read()]);
      return results.shift();
    },
    now: () => NOW,
    schedule: (at) => scheduled.push(at),
    cancel: () => {},
    report: () => assert.fail('A completed step reports nothing'),
  });
  assert.equal(await runner.run(channelId, payer), true);
  assert.deepEqual(seen[0], [
    channelId,
    payer,
    { [channelId]: { startedAt: NOW } },
  ]);
  assert.deepEqual(scheduled, [NOW + 3605 * 1000]);
  assert.deepEqual((await intents.read())[channelId], {
    startedAt: NOW,
    signature,
    requested: true,
    readyAt: NOW + 3605 * 1000,
  });
  assert.equal(await runner.run(channelId, payer), true);
  assert.deepEqual((await intents.read())[channelId], {
    startedAt: NOW,
    signature,
    requested: true,
    done: true,
  });
  assert.equal(await runner.run(channelId, payer), true);
  assert.equal(seen.length, 2);
});

void test('a refused first step clears its intent and an unreadable one waits without a retry', async () => {
  const intents = recoveryIntentStore(
    await profile(),
    async () => new Set([channelId]),
  );
  const scheduled: number[] = [];
  const reported: string[] = [];
  let result: unknown = {
    step: WITHDRAW_STEPS.REFUSED,
    retryAfterSeconds: null,
  };
  const runner = recoveryRunner({
    intents,
    step: async () => result,
    now: () => NOW,
    schedule: (at) => scheduled.push(at),
    cancel: () => {},
    report: (code) => reported.push(code),
  });
  await runner.run(channelId, payer);
  assert.deepEqual(await intents.read(), {});
  result = { step: 'unknown', retryAfterSeconds: null };
  await runner.run(channelId, payer);
  assert.deepEqual(await intents.read(), {
    [channelId]: { startedAt: NOW, readyAt: NOW + 30_000, halted: true },
  });
  assert.deepEqual(scheduled, []);
  assert.deepEqual(reported, [
    RECOVERY_CODES.REFUSED,
    RECOVERY_CODES.UNREADABLE,
  ]);
});

void test('only the main frame with the expected paying wallet may start a withdraw', async () => {
  let accepted = true;
  let rows = [
    {
      ...recoveryRows({
        channels: [source()],
        listed: new Set(),
        intents: {},
        solLamports: null,
        now: NOW,
      })[0]!,
    },
  ];
  const runs: string[] = [];
  const opened: string[] = [];
  const handlers = recoveryHandlers({
    accepts: () => accepted,
    payer: () => payer,
    rows: async () => rows,
    async run(id) {
      runs.push(id);
      rows = [
        {
          ...rows[0]!,
          state: RECOVERY_STATE.DONE,
          signature,
          feeLamports: '0',
        },
      ];
      return true;
    },
    open: async (value) => {
      opened.push(value);
    },
    now: () => NOW,
    failed: () => assert.fail('No handler fails here'),
  });
  const event = { sender: {}, senderFrame: {} };
  assert.equal(await handlers.start(event, [channelId, other]), null);
  assert.equal(await handlers.start(event, [channelId]), null);
  assert.equal(await handlers.openTransaction(event, [channelId]), false);
  assert.equal(
    (await handlers.start(event, [channelId, payer]))?.state,
    RECOVERY_STATE.DONE,
  );
  assert.deepEqual(runs, [channelId]);
  assert.deepEqual(await handlers.list(event, []), rows);
  assert.equal(await handlers.openTransaction(event, [channelId]), true);
  assert.deepEqual(opened, [signature]);
  accepted = false;
  assert.equal(await handlers.list(event, []), null);
  assert.equal(await handlers.start(event, [channelId, payer]), null);
  assert.equal(await handlers.openTransaction(event, [channelId]), false);
});

void test('the recovery utility waits for the paying key, runs one withdraw step and reports it', async () => {
  const listeners: ((event: { data: unknown }) => void)[] = [];
  const posted: unknown[] = [];
  const accepted: unknown[] = [];
  let code: number | undefined;
  const port = {
    on(_event: 'message', listener: (event: { data: unknown }) => void) {
      listeners.push(listener);
    },
    postMessage: (message: unknown) => posted.push(message),
  };
  const done = runBuyerRecovery(
    port,
    async (key) => {
      accepted.push(key);
      return { step: WITHDRAW_STEPS.NOTHING };
    },
    (value) => {
      code = value;
    },
  );
  for (const listener of listeners) listener({ data: 'noise' });
  for (const listener of listeners)
    listener({ data: { kind: BUYER_SIDECAR.PAYER, key: [1, 2] } });
  await done;
  assert.deepEqual(accepted, [[1, 2]]);
  assert.deepEqual(posted, [
    { kind: BUYER_SIDECAR.RECOVERED, result: { step: WITHDRAW_STEPS.NOTHING } },
  ]);
  assert.equal(code, 0);
  const failed: unknown[] = [];
  let failedCode: number | undefined;
  const failing = runBuyerRecovery(
    {
      on: (_event, listener) =>
        listener({ data: { kind: BUYER_SIDECAR.PAYER, key: [1] } }),
      postMessage: (message: unknown) => failed.push(message),
    },
    async () => {
      throw new Error('synthetic');
    },
    (value) => {
      failedCode = value;
    },
  );
  await failing;
  assert.deepEqual(failed, [{ kind: BUYER_SIDECAR.ERROR }]);
  assert.equal(failedCode, 1);
});

void test('a withdraw stops the idle buyer, runs alone and always starts the buyer again', async () => {
  let saved: string | undefined;
  const budget = new X402Budget({
    read: async () => saved,
    write: async (text) => {
      saved = text;
    },
  });
  const client = devnetClient(budget, async () =>
    Response.json({
      version: 1,
      policyId: '00000000-0000-4000-8000-000000000003',
      model: 'qwen3-0.6b',
      maxTokens: 128,
      maxAtomic: '0',
      network: DEVNET,
      mint: DEVNET_USDC,
      payer,
    }),
  );
  const calls: string[] = [];
  let idle = true;
  const buyer = automaticBuyer(
    {
      async start() {
        calls.push('start');
        return {
          url: 'http://127.0.0.1:8090/v1/chat/completions',
          token: 'synthetic-private-token',
        };
      },
      stop: async () => {},
      async stopWhenIdle() {
        calls.push('stop-if-idle');
        return idle;
      },
      close: async () => {},
    },
    client,
    budget,
  );
  await buyer.start();
  calls.length = 0;
  const step = async () => {
    calls.push('withdraw');
    return 'step';
  };
  assert.equal(await buyer.recover(step), 'step');
  assert.deepEqual(calls, ['stop-if-idle', 'withdraw', 'start']);
  calls.length = 0;
  await assert.rejects(
    buyer.recover(async () => {
      calls.push('withdraw');
      throw new Error('synthetic');
    }),
  );
  assert.deepEqual(calls, ['stop-if-idle', 'withdraw', 'start']);
  idle = false;
  calls.length = 0;
  await assert.rejects(buyer.recover(step));
  assert.deepEqual(calls, ['stop-if-idle']);
  await buyer.close();
});
