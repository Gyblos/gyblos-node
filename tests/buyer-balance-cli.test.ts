import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import test, { type TestContext } from 'node:test';

import { buyerBalanceReport } from '@gyblos/buyer/buyer-balance';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { buyerBalanceLines } from '../apps/node/src/buyer-balance-cli';
import { answers, home, owner, role } from './support/buyer-init';

async function initializedHome(t: TestContext) {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc: '0' },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const file = rolePathIn(
    fixture.environment,
    P2P_ROLES.BUYER,
    ROLE_FILES.roleConfig,
  );
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(role()), { mode: 0o600 });
  return fixture;
}

void test('buyer balance reads the wallet USDC and SOL and prints them in exact units', async (t) => {
  const fixture = await initializedHome(t);
  const calls: string[] = [];
  const report = await buyerBalanceReport(fixture.environment, {
    usdc: async (payer, rpcUrl, mint) => {
      calls.push(`usdc ${payer} ${rpcUrl} ${mint}`);
      return '1250000';
    },
    sol: async (payer, rpcUrl) => {
      calls.push(`sol ${payer} ${rpcUrl}`);
      return '5000000000';
    },
  });
  assert.deepEqual(report, {
    command: 'balance',
    network: SOLANA_NETWORKS.DEVNET,
    wallet: owner,
    usdcAtomic: '1250000',
    solLamports: '5000000000',
  });
  assert.deepEqual(calls, [
    `usdc ${owner} ${role().rpcUrl} ${role().mint}`,
    `sol ${owner} ${role().rpcUrl}`,
  ]);
  assert.deepEqual(buyerBalanceLines(report), [
    `Network: ${SOLANA_NETWORKS.DEVNET}`,
    `Wallet: ${owner}`,
    'USDC balance: 1.25 USDC',
    'SOL balance: 5.000000000 SOL',
  ]);
});

void test('buyer balance asks for buyer init without a buyer home', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await assert.rejects(
    buyerBalanceReport(fixture.environment, {
      usdc: async () => '0',
      sol: async () => '0',
    }),
    /Run `gyblos buyer init` first/,
  );
});

void test('buyer balance refuses when a balance cannot be read instead of printing zero', async (t) => {
  const fixture = await initializedHome(t);
  await assert.rejects(
    buyerBalanceReport(fixture.environment, {
      usdc: async () => null,
      sol: async () => '1',
    }),
    /Could not read the buyer's USDC balance from the RPC/,
  );
  await assert.rejects(
    buyerBalanceReport(fixture.environment, {
      usdc: async () => '1',
      sol: async () => null,
    }),
    /Could not read the buyer's SOL balance from the RPC/,
  );
});
