import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { PAID_WITHDRAW_CODES } from '@gyblos/buyer/constants';
import { DEVNET_USDC } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { closeMain } from '@gyblos/node-app/buyer-channel-close-cli';
import {
  withdrawEntry,
  main as withdrawMain,
} from '@gyblos/node-app/buyer-withdraw-paid';
import { withdrawCode } from '@gyblos/node-app/cli-failure';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { WITHDRAW_STEPS } from '@gyblos/node/buyer-withdraw';
import {
  WITHDRAW_PHASES,
  type BatchRecoveryResult,
} from '@gyblos/payments-upto/batch-session';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';

import {
  buyer,
  configured,
  detailOf,
  document,
  payload,
} from './support/buyer-cli-json';
import { inHome, setupBuyer } from './support/buyer-home';
import { home } from './support/buyer-init';
import { multisellerLoopback } from './support/multiseller-session';

void test('buyer withdraw answers --json with one document and keeps exit code 2', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-withdraw-json-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await setupBuyer(directory, DEVNET_USDC);
  const pending: BatchRecoveryResult = {
    channelId: 'ab'.repeat(32),
    step: WITHDRAW_STEPS.CLOSE_REQUESTED,
    transaction: 'synthetic-signature',
    confirmed: true,
    retryAfterSeconds: 900,
    settlement: null,
    failure: null,
    failurePhase: null,
  };
  const output: string[] = [];
  await inHome(directory, async (errors) => {
    const printed: string[] = [];
    await withdrawMain(
      async () => [pending],
      (line) => printed.push(line),
      {
        yes: true,
        json: true,
        output: (text) => output.push(text),
      },
    );
    assert.deepEqual(printed, []);
    assert.deepEqual(errors, []);
    assert.equal(process.exitCode, 2);
  });
  const doc = document(output.join(''));
  assert.equal(doc.ok, true);
  const data = payload(output.join(''));
  assert.deepEqual(data.retryAfterSeconds, 900);
  assert.deepEqual(data.summary, {
    claimable: 0,
    'close-requested': 1,
    waiting: 0,
    distributed: 0,
    nothing: 0,
    refused: 0,
    failed: 0,
  });
});

void test('buyer withdraw --json reports usage and a missing role without human text', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const usage = buyer(fixture.environment, ['withdraw', '--nope', '--json']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stderr, '');
  const usageDoc = document(usage.stdout);
  assert.equal(usageDoc.code, 'CLI_USAGE');
  assert.equal(detailOf(usageDoc).code, 'PAID_WITHDRAW_USAGE');
  const noRole = buyer(fixture.environment, ['withdraw', '--json']);
  assert.equal(noRole.status, 1);
  assert.equal(noRole.stderr, '');
  const roleDoc = document(noRole.stdout);
  assert.equal(roleDoc.code, 'CLI_CONFIG_MISSING');
  assert.equal(detailOf(roleDoc).code, 'PAID_WITHDRAW_ROLE_INVALID');
});

void test('buyer channels close --json settles a channel with one document', async (t) => {
  const f = await openedChannels(t);
  const out: string[] = [];
  const err: string[] = [];
  const code = await closeMain(['3434', '--json'], {
    environment: { GYBLOS_HOME: join(f.a.root, 'multi') },
    now: f.a.now,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    start: async () => {
      const pool = createBuyerSessionPool(f.options);
      return {
        closeChannel: pool.closeChannel,
        close: async () => {
          await pool.close();
        },
      };
    },
  });
  assert.equal(code, undefined);
  assert.deepEqual(err, []);
  const doc = document(out.join(''));
  assert.equal(doc.ok, true);
  const data = payload(out.join(''));
  assert.equal(data.seller, '34343434');
  assert.equal(data.outcome, 'settled');
  assert.ok(data.settlement);
});

void test('buyer channels close --json reports its refusals without human text', async (t) => {
  const fixture = await configured(t);
  const noMatch = buyer(fixture.environment, [
    'channels',
    'close',
    'ffff',
    '--json',
  ]);
  assert.equal(noMatch.status, 1);
  assert.equal(noMatch.stderr, '');
  const doc = document(noMatch.stdout);
  assert.equal(doc.ok, false);
  assert.equal(doc.code, 'CLI_USAGE');
  assert.equal(detailOf(doc).code, 'CHANNEL_CLOSE_NO_MATCH');
  const usage = buyer(fixture.environment, ['channels', 'close', '--json']);
  assert.equal(usage.status, 1);
  assert.equal(usage.stderr, '');
  const usageDoc = document(usage.stdout);
  assert.equal(usageDoc.code, 'CLI_USAGE');
  assert.equal(detailOf(usageDoc).code, 'CHANNEL_CLOSE_USAGE');
});

void test('a channel whose payment is uncertain is refused as one failure document', async (t) => {
  const f = await openedChannels(t);
  const out: string[] = [];
  const err: string[] = [];
  const code = await closeMain(['3434', '--json'], {
    environment: { GYBLOS_HOME: join(f.a.root, 'multi') },
    now: f.a.now,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    start: async () => ({
      closeChannel: async () => {
        throw new PaymentSessionError(SESSION_CODES.UNVERIFIED);
      },
      close: async () => {},
    }),
  });
  assert.equal(code, 1);
  assert.deepEqual(err, []);
  const doc = document(out.join(''));
  assert.equal(doc.ok, false);
  assert.equal(doc.code, 'CLI_REMOTE_FAILED');
  assert.equal(detailOf(doc).code, 'CHANNEL_CLOSE_UNCERTAIN');
});

void test('buyer withdraw --json on mainnet refuses without asking', async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), 'gyblos-withdraw-mainnet-json-'),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  await setupBuyer(directory, solanaChain(SOLANA_NETWORKS.MAINNET).usdc);
  const output: string[] = [];
  await inHome(directory, async () => {
    await withdrawMain(
      async () => {
        throw new Error('nothing must be withdrawn');
      },
      () => {},
      {
        json: true,
        confirm: async () => assert.fail('--json must not ask'),
        output: (text) => output.push(text),
      },
    );
    assert.equal(process.exitCode, 1);
  });
  const doc = document(output.join(''));
  assert.equal(doc.ok, false);
  assert.equal(doc.code, 'CLI_USAGE');
  assert.equal(detailOf(doc).code, 'PAID_WITHDRAW_NOT_CONFIRMED');
});

void test('channels close --json on mainnet refuses to sign without asking', async (t) => {
  const f = await openedChannels(t);
  const out: string[] = [];
  const code = await closeMain(['3434', '--json'], {
    environment: { GYBLOS_HOME: join(f.a.root, 'multi') },
    now: f.a.now,
    out: (text) => out.push(text),
    start: async () => ({
      closeChannel: async (nodeId: string) => ({
        channelId: nodeId,
        settlement: undefined,
      }),
      close: async () => {},
    }),
    wallet: async () => ({ mainnet: true, buyer: 'synthetic-buyer-wallet' }),
    confirm: async () => assert.fail('--json must not ask'),
    withdraw: async () => {
      throw new Error('nothing must be signed');
    },
  });
  assert.equal(code, 1);
  const doc = document(out.join(''));
  assert.equal(doc.ok, false);
  assert.equal(doc.code, 'CLI_USAGE');
  assert.equal(detailOf(doc).code, 'PAID_WITHDRAW_NOT_CONFIRMED');
});

async function openedChannels(t: TestContext) {
  const f = await multisellerLoopback(undefined, undefined, undefined, {
    buyerNodeId: '12'.repeat(32),
    sellers: ['34'.repeat(32), '56'.repeat(32)],
  });
  t.after(f.close);
  const signal = new AbortController().signal;
  const pool = createBuyerSessionPool(f.options);
  await pool.execute(await f.offers[0]!.quote(1), f.offers[0]!.input, signal);
  await pool.close();
  return f;
}

void test('every withdraw failure code keeps its bucket', () => {
  const buckets: Record<string, string> = {
    [WITHDRAW_PHASES.POOL]: 'CLI_PRIVATE_FILE_UNREADABLE',
    [WITHDRAW_PHASES.OPENING]: 'CLI_REMOTE_FAILED',
    [WITHDRAW_PHASES.OBSERVATION]: 'CLI_REMOTE_FAILED',
    [WITHDRAW_PHASES.WITHDRAWAL]: 'CLI_REMOTE_FAILED',
  };
  for (const [phase, bucket] of Object.entries(buckets)) {
    const message =
      PAID_WITHDRAW_CODES.PHASES[
        phase as keyof typeof PAID_WITHDRAW_CODES.PHASES
      ];
    assert.equal(withdrawEntry(withdrawCode(message)).code, bucket, phase);
  }
});
