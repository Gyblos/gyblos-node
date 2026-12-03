import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { getAddressDecoder } from '@solana/kit';

import { desktopRecoveryPaths } from '@gyblos/config/home-desktop';
import { desktopDiagnostics } from '@gyblos/desktop/desktop-diagnostics';
import { networkFailure } from '@gyblos/desktop/network-diagnostics';
import {
  RECOVERY_CODE_LEVELS,
  RECOVERY_CODES,
  RECOVERY_PHASES,
  type RecoveryCode,
} from '@gyblos/desktop/recovery-constants';
import { RecoveryPayerError } from '@gyblos/desktop/recovery-errors';
import { recoveryHandlers } from '@gyblos/desktop/recovery-handlers';
import {
  recoveryIntentStore,
  type RecoveryIntents,
} from '@gyblos/desktop/recovery-intents';
import { recoveryRows } from '@gyblos/desktop/recovery-rows';
import { recoveryRunner } from '@gyblos/desktop/recovery-runner';
import { PaidSellerLimitError } from '@gyblos/desktop/x402-model';
import { buyerRecoveryChannels } from '@gyblos/node/buyer-recovery-channels';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import { buyerChannelWithdraw } from '@gyblos/node/buyer-withdraw-channel';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';
import { writePrivateFile } from '@gyblos/runtime/private-file';

const channelId = 'So11111111111111111111111111111111111111112';
const payer = '11111111111111111111111111111111';
const signature =
  '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
const NOW = 1_800_000_000_000;
const CANARY = 'synthetic-canary-secret';

async function profile() {
  return mkdtemp(join(tmpdir(), 'desktop-recovery-retry-'));
}
async function rig(held?: RecoveryIntents, live = [channelId]) {
  const home = await profile();
  if (held)
    await writePrivateFile(
      desktopRecoveryPaths(home).state,
      JSON.stringify(held),
      65536,
    );
  const intents = recoveryIntentStore(home, async () => new Set(live));
  const scheduled: number[] = [];
  const reported: RecoveryCode[] = [];
  const steps: unknown[] = [];
  const runner = recoveryRunner({
    intents,
    async step() {
      const next = steps.shift();
      if (next instanceof Error) throw next;
      return next;
    },
    now: () => NOW,
    schedule: (at) => scheduled.push(at - NOW),
    report: (code) => reported.push(code),
  });
  return { home, intents, scheduled, reported, steps, runner };
}
function source() {
  return {
    channelId,
    seller: 'Vote111111111111111111111111111111111111111',
    sellerNodeId: '12'.repeat(32),
    depositAtomic: '1000000',
    spentAtomic: '250000',
    open: true,
    graceSeconds: 3600,
  };
}
const waiting = { startedAt: NOW, readyAt: NOW, requested: true as const };

void test('a busy buyer or a missing paying key adds no intent for a new withdraw and retries a resumed one in 30 seconds', async () => {
  const fresh = await rig();
  fresh.steps.push(new PaidSellerLimitError('synthetic'));
  assert.equal(await fresh.runner.run(channelId, payer), true);
  assert.deepEqual(await fresh.intents.read(), {});
  assert.deepEqual(fresh.scheduled, []);
  const resumed = await rig({ [channelId]: waiting });
  resumed.steps.push(new RecoveryPayerError(), new PaidSellerLimitError('x'));
  await resumed.runner.run(channelId, payer);
  await resumed.runner.run(channelId, payer);
  assert.deepEqual(await resumed.intents.read(), { [channelId]: waiting });
  assert.deepEqual(resumed.scheduled, [30_000, 30_000]);
  assert.deepEqual(
    [...fresh.reported, ...resumed.reported],
    [RECOVERY_CODES.BUSY, RECOVERY_CODES.PAYER_MISSING, RECOVERY_CODES.BUSY],
  );
});

void test('a failing withdraw backs off exponentially up to a cap and starts over after a step completes', async () => {
  const run = await rig({ [channelId]: waiting });
  for (let index = 0; index < 8; index++) run.steps.push(new Error(CANARY));
  for (let index = 0; index < 8; index++)
    await run.runner.run(channelId, payer);
  assert.deepEqual(
    run.scheduled,
    [30, 60, 120, 240, 480, 960, 1800, 1800].map((seconds) => seconds * 1000),
  );
  assert.deepEqual(await run.intents.read(), { [channelId]: waiting });
  run.steps.push(
    { step: WITHDRAW_STEPS.WAITING, retryAfterSeconds: 5 },
    new Error(CANARY),
  );
  run.scheduled.length = 0;
  await run.runner.run(channelId, payer);
  await run.runner.run(channelId, payer);
  assert.deepEqual(run.scheduled, [5_000, 30_000]);
  assert.ok(run.reported.every((code) => code === RECOVERY_CODES.STEP_FAILED));
});

void test('a withdraw that returns no result is recorded as failed and not retried on its own', async () => {
  const run = await rig();
  run.steps.push(null);
  await run.runner.run(channelId, payer);
  assert.deepEqual(await run.intents.read(), {
    [channelId]: { startedAt: NOW, readyAt: NOW + 30_000 },
  });
  assert.deepEqual(run.scheduled, []);
  assert.deepEqual(run.reported, [RECOVERY_CODES.NO_RESULT]);
});

void test('a refused step of a resumed withdraw keeps its intent', async () => {
  const run = await rig({ [channelId]: waiting });
  run.steps.push({ step: WITHDRAW_STEPS.REFUSED, retryAfterSeconds: null });
  await run.runner.run(channelId, payer);
  assert.deepEqual(await run.intents.read(), { [channelId]: waiting });
  assert.deepEqual(run.reported, [RECOVERY_CODES.REFUSED]);
});

void test('the fee counts the close transaction until the close was actually requested', async () => {
  const run = await rig();
  const fee = async () =>
    recoveryRows({
      channels: [source()],
      listed: null,
      intents: await run.intents.read(),
      solLamports: null,
    })[0]?.feeLamports;
  run.steps.push(
    { step: WITHDRAW_STEPS.FAILED, retryAfterSeconds: null },
    {
      step: WITHDRAW_STEPS.CLOSE_REQUESTED,
      retryAfterSeconds: 3600,
      transaction: signature,
    },
    { step: WITHDRAW_STEPS.FAILED, retryAfterSeconds: null },
  );
  await run.runner.run(channelId, payer);
  assert.equal(await fee(), '10000');
  await run.runner.run(channelId, payer);
  assert.equal(await fee(), '5000');
  await run.runner.run(channelId, payer);
  assert.equal(await fee(), '5000');
  assert.deepEqual(run.reported, [
    RECOVERY_CODES.WITHDRAW_FAILED,
    RECOVERY_CODES.WITHDRAW_FAILED,
  ]);
});

void test('finished withdraws of channels that left the pool are pruned, so recovery stays available', async () => {
  const decoder = getAddressDecoder();
  const gone = Array.from({ length: 64 }, (_, index) =>
    decoder.decode(new Uint8Array(32).fill(index + 1)),
  );
  const kept = gone.pop()!;
  const held: RecoveryIntents = Object.fromEntries(
    gone.map((id) => [id, { startedAt: NOW, done: true as const }]),
  );
  held[kept] = { startedAt: NOW, done: true };
  const run = await rig(held, [channelId, kept]);
  run.steps.push({ step: WITHDRAW_STEPS.NOTHING, retryAfterSeconds: null });
  await run.runner.run(channelId, payer);
  assert.deepEqual(await run.intents.read(), {
    [kept]: { startedAt: NOW, done: true },
    [channelId]: { startedAt: NOW, done: true },
  });
});

void test('only unfinished withdraws of channels still in the pool resume after a restart', async () => {
  const other = 'SysvarRent111111111111111111111111111111111';
  const run = await rig();
  run.runner.resume(
    {
      [channelId]: { startedAt: NOW, readyAt: NOW + 7_000 },
      [other]: { startedAt: NOW },
    },
    new Set([channelId]),
  );
  run.runner.resume(
    { [channelId]: { startedAt: NOW, done: true } },
    new Set([channelId]),
  );
  assert.deepEqual(run.scheduled, [7_000]);
});

void test('recovery diagnostics carry only fixed codes, and a failing sink never changes the withdraw', async () => {
  const records: DiagnosticRecord[] = [];
  for (const sink of [
    (record: DiagnosticRecord) => records.push(record),
    () => {
      throw new Error(CANARY);
    },
  ]) {
    const report = desktopDiagnostics({
      component: 'desktop-recovery',
      operation: 'withdraw',
      phases: Object.values(RECOVERY_PHASES),
      codes: Object.values(RECOVERY_CODES),
      sink,
    });
    const home = await profile();
    const intents = recoveryIntentStore(home, async () => new Set([channelId]));
    const scheduled: number[] = [];
    const runner = recoveryRunner({
      intents,
      step: async () => {
        throw new Error(CANARY + ' ' + home);
      },
      now: () => NOW,
      schedule: (at) => scheduled.push(at - NOW),
      report: (code) =>
        report(RECOVERY_PHASES.STEP, code, RECOVERY_CODE_LEVELS[code]),
    });
    assert.equal(await runner.run(channelId, payer), true);
    assert.deepEqual(scheduled, [30_000]);
    assert.deepEqual(Object.keys(await intents.read()), [channelId]);
    const failed: string[] = [];
    const handlers = recoveryHandlers({
      accepts: () => true,
      payer: () => payer,
      rows: async () => {
        throw new Error(CANARY);
      },
      run: async () => true,
      open: async () => {},
      now: () => NOW,
      failed: (phase) => {
        failed.push(phase);
        report(phase, RECOVERY_CODES.HANDLER_FAILED, 'error');
      },
    });
    const event = { sender: {}, senderFrame: {} };
    assert.equal(await handlers.list(event, []), null);
    assert.equal(await handlers.start(event, [channelId, payer]), null);
    assert.equal(await handlers.openTransaction(event, [channelId]), false);
    assert.deepEqual(failed, ['list', 'start', 'open']);
    networkFailure(sink)('save');
  }
  assert.deepEqual(
    records.map((record) => [record.component, record.phase, record.code]),
    [
      ['desktop-recovery', 'step', RECOVERY_CODES.STEP_FAILED],
      ['desktop-recovery', 'list', RECOVERY_CODES.HANDLER_FAILED],
      ['desktop-recovery', 'start', RECOVERY_CODES.HANDLER_FAILED],
      ['desktop-recovery', 'open', RECOVERY_CODES.HANDLER_FAILED],
      ['desktop-network', 'save', 'NETWORK_SAVE_FAILED'],
    ],
  );
  assert.ok(!JSON.stringify(records).includes(CANARY));
  assert.ok(!JSON.stringify(records).includes(tmpdir()));
});

void test('the desktop withdraw records a content-free failure, and a failing sink keeps its outcome', async () => {
  const home = await profile();
  const records: DiagnosticRecord[] = [];
  const failure = new Error(CANARY + ' ' + home);
  for (const sink of [
    (record: DiagnosticRecord) => records.push(record),
    () => {
      throw new Error(CANARY);
    },
  ])
    await assert.rejects(
      buyerChannelWithdraw(undefined, undefined, sink)(
        { GYBLOS_HOME: home },
        async () => {
          throw failure;
        },
        channelId,
      ),
      (error) => error === failure,
    );
  assert.deepEqual(
    records.map((record) => [record.component, record.phase, record.code]),
    [['buyer-withdraw', 'setup', 'BUYER_WITHDRAW_FAILED']],
  );
  assert.ok(!JSON.stringify(records).includes(CANARY));
  assert.ok(!JSON.stringify(records).includes(home));
});

void test('a buyer home without payment channels has nothing to recover', async () => {
  assert.deepEqual(
    await buyerRecoveryChannels({ GYBLOS_HOME: await profile() }),
    [],
  );
});
