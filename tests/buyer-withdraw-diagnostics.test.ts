import assert from 'node:assert/strict';
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  unlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_GENESIS } from '@gyblos/config';
import { ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { batchPoolChannelPaths } from '@gyblos/config/home-payments';
import { main } from '@gyblos/node-app/buyer-withdraw-paid';
import { buyerChainWithdraw } from '@gyblos/node/buyer-withdraw';
import { loadRole, roleSigner, setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  PaymentSessionError,
  SESSION_CODES,
} from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { inHome } from './support/buyer-home';
import { MINT, poolIn, syntheticTerms } from './support/buyer-withdraw-pool';

void test('a missing channel journal names the pool boundary, not the generic wrapper', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const home = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-withdraw-diagnostics-'),
  );
  t.after(async () => rm(home, { recursive: true, force: true }));
  let stderr: string[] = [];
  let exit: typeof process.exitCode;
  let printed: string[] = [];
  const records: DiagnosticRecord[] = [];
  await inHome(home, async (errors) => {
    await setupRole({ role: P2P_ROLES.BUYER, mint: MINT });
    const terms = await syntheticTerms();
    const paths = await poolIn(home, terms);
    await unlink(batchPoolChannelPaths(paths, terms.sellerNodeId).state);
    const withdraw = buyerChainWithdraw(
      async () => DEVNET_GENESIS,
      undefined,
      (record) => records.push(record),
    );
    const role = await loadRole(P2P_ROLES.BUYER);
    await assert.rejects(
      withdraw(role, async () => assert.fail('no channel reaches the report')),
      (error: unknown) =>
        error instanceof PaymentSessionError &&
        error.code === SESSION_CODES.UNVERIFIED &&
        'phase' in error &&
        error.phase === 'pool',
    );
    const results = await main(withdraw, (line) => printed.push(line));
    assert.equal(results, undefined);
    stderr = errors;
    exit = process.exitCode;
    assert.ok(
      !JSON.stringify(records).includes(terms.sellerNodeId),
      'journal content stays out of diagnostics',
    );
  });
  assert.equal(exit, 1);
  assert.equal(printed.length, 0);
  assert.equal(records.length, 2);
  for (const record of records) {
    assert.equal(record.component, 'buyer-withdraw');
    assert.equal(record.operation, 'withdraw');
    assert.equal(record.phase, 'pool');
    assert.equal(record.code, SESSION_CODES.UNVERIFIED);
    assert.equal(record.outcome, 'failure');
    assert.equal(record.level, 'error');
  }
  assert.ok(
    stderr.some(
      (line) =>
        line.startsWith('PAID_WITHDRAW_JOURNAL:') &&
        line.includes(SESSION_CODES.UNVERIFIED),
    ),
    `expected the journal boundary line, got ${JSON.stringify(stderr)}`,
  );
  assert.ok(
    !stderr.some((line) => line.includes('the RPC, the wallet SOL')),
    'the generic remediation must not name the wrong boundary',
  );
});

void test('a channel refused by its own journal names the pool phase in its result line', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const home = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-withdraw-diagnostics-'),
  );
  t.after(async () => rm(home, { recursive: true, force: true }));
  let stderr: string[] = [];
  let exit: typeof process.exitCode;
  const printed: string[] = [];
  const records: DiagnosticRecord[] = [];
  await inHome(home, async (errors) => {
    await setupRole({ role: P2P_ROLES.BUYER, mint: MINT });
    const payer = await roleSigner(P2P_ROLES.BUYER, P2P_ROLES.BUYER);
    const terms = await syntheticTerms({ buyer: payer.address });
    await poolIn(home, terms);
    const withdraw = buyerChainWithdraw(
      async () => DEVNET_GENESIS,
      undefined,
      (record) => records.push(record),
    );
    await main(withdraw, (line) => printed.push(line));
    stderr = errors;
    exit = process.exitCode;
  });
  assert.equal(exit, 1);
  const summary = JSON.parse(printed.at(-1)!) as {
    summary: Record<string, number>;
  };
  assert.deepEqual(
    printed.slice(0, -1).map((line) => JSON.parse(line)),
    [
      {
        channelId: '',
        step: 'refused',
        transaction: null,
        confirmed: false,
        retryAfterSeconds: null,
        settlement: null,
        failure: SESSION_CODES.UNVERIFIED,
        failurePhase: 'pool',
      },
    ],
  );
  assert.equal(summary.summary.refused, 1);
  assert.ok(
    stderr.some((line) => line.startsWith('PAID_WITHDRAW_REFUSED:')),
    `expected the refused line, got ${JSON.stringify(stderr)}`,
  );
  assert.equal(records.length, 1);
  assert.equal(records[0]!.phase, 'pool');
  assert.equal(records[0]!.code, SESSION_CODES.UNVERIFIED);
});

void test('a channel bound to another payer fails its own step with the pool phase', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const home = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-withdraw-diagnostics-'),
  );
  t.after(async () => rm(home, { recursive: true, force: true }));
  let stderr: string[] = [];
  let exit: typeof process.exitCode;
  const printed: string[] = [];
  const records: DiagnosticRecord[] = [];
  await inHome(home, async (errors) => {
    await setupRole({ role: P2P_ROLES.BUYER, mint: MINT });
    await poolIn(home, await syntheticTerms());
    const withdraw = buyerChainWithdraw(
      async () => DEVNET_GENESIS,
      undefined,
      (record) => records.push(record),
    );
    await main(withdraw, (line) => printed.push(line));
    stderr = errors;
    exit = process.exitCode;
  });
  assert.equal(exit, 1);
  const [row] = printed.slice(0, -1).map(
    (line) =>
      JSON.parse(line) as {
        step: string;
        failure: string;
        failurePhase: string;
      },
  );
  assert.equal(row!.step, 'failed');
  assert.equal(row!.failure, SESSION_CODES.BINDING);
  assert.equal(row!.failurePhase, 'pool');
  assert.ok(
    !printed.join('\n').includes('"wire"') &&
      !printed.join('\n').includes('"opening"'),
  );
  assert.ok(
    stderr.some((line) => line.startsWith('PAID_WITHDRAW_FAILED:')),
    `expected the failed line, got ${JSON.stringify(stderr)}`,
  );
  assert.equal(records.length, 1);
  assert.equal(records[0]!.phase, 'pool');
  assert.equal(records[0]!.code, SESSION_CODES.BINDING);
});

void test('paidChainFailure maps a tagged boundary to its own remediation', async () => {
  const { BatchRecoveryError, WITHDRAW_PHASES } =
    await import('@gyblos/payments-upto/batch-session');
  const { paidChainFailure } = await import('@gyblos/buyer/paid-chain');
  const { PAID_WITHDRAW_CODES } = await import('@gyblos/buyer/constants');
  const boundary = new BatchRecoveryError(
    WITHDRAW_PHASES.OBSERVATION,
    SESSION_CODES.UNAVAILABLE,
  );
  assert.equal(
    paidChainFailure(boundary, PAID_WITHDRAW_CODES),
    `${PAID_WITHDRAW_CODES.PHASES[WITHDRAW_PHASES.OBSERVATION]} (${SESSION_CODES.UNAVAILABLE})`,
  );
  assert.equal(
    paidChainFailure(
      new PaymentSessionError(SESSION_CODES.UNVERIFIED),
      PAID_WITHDRAW_CODES,
    ),
    `${PAID_WITHDRAW_CODES.INCOMPLETE} (${SESSION_CODES.UNVERIFIED})`,
  );
  assert.equal(
    paidChainFailure(new Error('private text'), PAID_WITHDRAW_CODES),
    PAID_WITHDRAW_CODES.INCOMPLETE,
  );
});

void test('the buyer command records the boundary in the buyer diagnostics log', async (t) => {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const home = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-withdraw-diagnostics-'),
  );
  t.after(async () => rm(home, { recursive: true, force: true }));
  let stderr: string[] = [];
  let rpcUrl = '';
  await inHome(home, async (errors) => {
    await setupRole({ role: P2P_ROLES.BUYER, mint: MINT });
    rpcUrl = (await loadRole(P2P_ROLES.BUYER)).rpcUrl;
    await main();
    stderr = errors;
  });
  const directory = rolePathIn(
    { GYBLOS_HOME: home },
    P2P_ROLES.BUYER,
    ROLE_FILES.diagnostics,
  );
  const files = await readdir(directory);
  assert.ok(files.length > 0);
  const text = (
    await Promise.all(
      files.map((name) => readFile(join(directory, name), 'utf8')),
    )
  ).join('');
  const records: DiagnosticRecord[] = text
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as DiagnosticRecord);
  const record = records.find(
    (row) => row.component === 'buyer-withdraw' && row.operation === 'withdraw',
  );
  assert.ok(record, `expected a buyer-withdraw record in ${files}`);
  assert.equal(record.phase, 'setup');
  assert.equal(record.code, 'BUYER_PAYMENT_NETWORK_MISMATCH');
  assert.ok(
    stderr.some((line) => line.startsWith('PAID_WITHDRAW_NETWORK_MISMATCH:')),
  );
  assert.ok(
    !text.includes(rpcUrl),
    'the diagnostics log never keeps the endpoint',
  );
});
