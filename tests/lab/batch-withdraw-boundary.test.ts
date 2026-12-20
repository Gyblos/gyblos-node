import assert from 'node:assert/strict';
import filesystem, { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { DEVNET } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { roleSigner, setupRole } from '@gyblos/node/roles';
import {
  recoverBatchPool,
  WITHDRAW_PHASES,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { batchNativeFinancial } from '../support/batch-native';
import { sessionNativeRpc } from '../support/session-native-rpc';

const NOW = 1_800_000_000_000;
const WITHDRAWAL_INTENT = 'gyblos:withdrawal:intent';

async function withdrawRig(t: TestContext) {
  t.mock.method(Date, 'now', () => NOW);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const root = await mkdtemp(join(tmpdir(), 'gyb-batch-withdraw-phases-'));
  const previousHome = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = root;
  t.after(() => {
    if (previousHome === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previousHome;
  });
  const mint = await generateKeyPairSigner();
  await setupRole({ role: P2P_ROLES.BUYER, mint: mint.address });
  const payer = await roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER);
  const rig = await batchNativeFinancial(
    () => NOW,
    {
      buyerNodeId: '12'.repeat(32),
      sellerNodeId: '34'.repeat(32),
    },
    { network: DEVNET, home: root, signers: { payer, mint } },
  );
  const opening = JSON.parse(await rig.buyer.open());
  const signed = await rig.vm.signer.signTransaction(
    opening.deposit.transaction,
    rig.vm.feePayer.address,
    rig.vm.network,
  );
  await rig.vm.signer.sendTransaction(signed, rig.vm.network);
  await rig.dispose();
  const local = sessionNativeRpc(rig.vm);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: root });
  const options = {
    paths,
    payer,
    rpcUrl: 'http://local.invalid',
    policy: { network: DEVNET, mint: mint.address },
    rpc: local.rpc,
  };
  return { local, options, paths };
}

async function journal(path: string) {
  return JSON.parse(await readFile(path, 'utf8')) as {
    pending: Record<string, string>;
  };
}

void test('a corrupt journaled withdrawal intent is a journal refusal, not chain evidence', async (t) => {
  const { local: _local, options, paths } = await withdrawRig(t);
  const state = await journal(paths.legacy.state);
  state.pending[WITHDRAWAL_INTENT] = JSON.stringify({
    step: 'bogus',
    wire: 'AA==',
    lastValidBlockHeight: '0',
    checkedSlot: '0',
  });
  await writeFile(paths.legacy.state, JSON.stringify(state));
  const refused = await recoverBatchPool(options);
  assert.equal(refused.length, 1);
  assert.equal(refused[0]!.failure, SESSION_CODES.BINDING);
  assert.equal(refused[0]!.failurePhase, WITHDRAW_PHASES.POOL);
});

void test('a withdrawal transaction that cannot be signed is a signing failure', async (t) => {
  const { local, options } = await withdrawRig(t);
  local.loseBlockhash(true);
  const interrupted = await recoverBatchPool({
    ...options,
    signal: new AbortController().signal,
  });
  assert.equal(interrupted.length, 1);
  assert.equal(interrupted[0]!.failure, SESSION_CODES.UNAVAILABLE);
  assert.equal(interrupted[0]!.failurePhase, WITHDRAW_PHASES.WITHDRAWAL);
});

void test('a cancel during the withdrawal account read stops before the journal intent', async (t) => {
  const { local, options, paths } = await withdrawRig(t);
  const reading = new AbortController();
  let accountReads = 0;
  local.beforeAccountRead(async () => {
    accountReads += 1;
    if (accountReads === 2) reading.abort();
  });
  const cancelled = await recoverBatchPool({
    ...options,
    signal: reading.signal,
  });
  assert.equal(accountReads, 2);
  assert.equal(
    (await journal(paths.legacy.state)).pending[WITHDRAWAL_INTENT],
    undefined,
  );
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0]!.failure, SESSION_CODES.UNAVAILABLE);
  assert.equal(cancelled[0]!.failurePhase, WITHDRAW_PHASES.WITHDRAWAL);
});

void test('a cancel while writing the withdrawal intent names the journal, not signing', async (t) => {
  const { options, paths } = await withdrawRig(t);
  const journaled = new AbortController();
  const rename = filesystem.rename;
  const patched = t.mock.method(
    filesystem,
    'rename',
    async (...args: Parameters<typeof rename>) => {
      await rename(...args);
      if (args[1] !== paths.legacy.state) return;
      const state = await journal(paths.legacy.state);
      if (state.pending[WITHDRAWAL_INTENT]) journaled.abort();
    },
  );
  t.after(() => {
    patched.mock.restore();
    syncBuiltinESMExports();
  });
  syncBuiltinESMExports();
  const cancelled = await recoverBatchPool({
    ...options,
    signal: journaled.signal,
  });
  assert.equal(journaled.signal.aborted, true);
  assert.equal(cancelled.length, 1);
  assert.equal(cancelled[0]!.failure, SESSION_CODES.UNAVAILABLE);
  assert.equal(cancelled[0]!.failurePhase, WITHDRAW_PHASES.POOL);
});

void test('a cancel after the withdrawal stage is not a journal refusal', async (t) => {
  const { local, options } = await withdrawRig(t);
  const cancelled = new AbortController();
  local.beforeSend(async () => {
    cancelled.abort();
    throw new Error('synthetic send lost');
  });
  const results = await recoverBatchPool({
    ...options,
    signal: cancelled.signal,
  });
  assert.equal(results.length, 1);
  assert.equal(results[0]!.failure, SESSION_CODES.UNAVAILABLE);
  assert.equal(results[0]!.failurePhase, WITHDRAW_PHASES.OBSERVATION);
});
