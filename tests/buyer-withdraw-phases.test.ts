import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';

import type { createSolanaRpc } from '@solana/kit';

import { DEVNET_GENESIS } from '@gyblos/config';
import { main } from '@gyblos/node-app/buyer-withdraw-paid';
import { buyerChainWithdraw } from '@gyblos/node/buyer-withdraw';
import { roleSigner, setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { inHome } from './support/buyer-home';
import {
  journalHints,
  MINT,
  poolIn,
  syntheticTerms,
} from './support/buyer-withdraw-pool';

const FAILING_RPC = {
  getGenesisHash: () => ({
    send: async () => {
      throw new Error('synthetic chain outage');
    },
  }),
} as unknown as ReturnType<typeof createSolanaRpc>;

async function phaseRun(
  t: TestContext,
  extraPending: Record<string, string> = {},
) {
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const home = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-withdraw-phases-'),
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
    const paths = await poolIn(home, terms);
    await journalHints(paths, terms, extraPending);
    const withdraw = buyerChainWithdraw(
      async () => DEVNET_GENESIS,
      FAILING_RPC,
      (record) => records.push(record),
    );
    await main(withdraw, (line) => printed.push(line));
    stderr = errors;
    exit = process.exitCode;
  });
  const [row] = printed.slice(0, -1).map(
    (line) =>
      JSON.parse(line) as {
        step: string;
        failure: string;
        failurePhase: string;
      },
  );
  return { exit, records, row, stderr };
}

void test('a channel whose opening proof cannot be rechecked names the opening phase', async (t) => {
  const { exit, records, row, stderr } = await phaseRun(t);
  assert.equal(exit, 1);
  assert.equal(row!.step, 'failed');
  assert.equal(row!.failure, SESSION_CODES.UNAVAILABLE);
  assert.equal(row!.failurePhase, 'opening');
  assert.equal(records.length, 1);
  assert.equal(records[0]!.phase, 'opening');
  assert.equal(records[0]!.code, SESSION_CODES.UNAVAILABLE);
  assert.ok(
    stderr.some((line) => line.startsWith('PAID_WITHDRAW_FAILED:')),
    `expected the failed line, got ${JSON.stringify(stderr)}`,
  );
});

void test('a channel whose chain evidence cannot be read names the observation phase', async (t) => {
  const { exit, records, row, stderr } = await phaseRun(t, {
    'gyblos:withdrawal:intent': '{}',
  });
  assert.equal(exit, 1);
  assert.equal(row!.step, 'failed');
  assert.equal(row!.failurePhase, 'observation');
  assert.equal(records.length, 1);
  assert.equal(records[0]!.phase, 'observation');
  assert.ok(
    stderr.some((line) => line.startsWith('PAID_WITHDRAW_FAILED:')),
    `expected the failed line, got ${JSON.stringify(stderr)}`,
  );
});
