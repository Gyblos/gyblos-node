import assert from 'node:assert/strict';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { WELCOME_NODES } from '@gyblos/config/desktop-login';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import {
  doctor,
  line,
  NODE_ID,
  paidToml,
  scenario,
  withOllama,
} from './support/doctor-fixture';

void test('doctor: a mainnet seller set up with another token fails payments like startup', () =>
  scenario({}, async (run) => {
    await withOllama(run);
    const toml = paidToml(run).replace(
      'network = "devnet"',
      'network = "mainnet"',
    );
    assert.notEqual(toml, paidToml(run));
    await writeFile(join(run.root, 'config.toml'), toml);
    const other = await doctor(run);
    assert.equal(other.code, 1);
    assert.match(
      line(other.output, 'payments'),
      /FAIL\s+payments\s+SELLER_PAYMENT_NETWORK_MISMATCH/,
    );
    const rolePath = join(run.seller, 'role.json');
    const role = JSON.parse(await readFile(rolePath, 'utf8'));
    await writeFile(
      rolePath,
      JSON.stringify({ ...role, mint: SOLANA_CHAINS.mainnet.usdc }),
    );
    assert.match(
      line((await doctor(run)).output, 'payments'),
      /^\s*OK\s+payments/,
    );
  }));

async function mainnetPaidSeller(run: Parameters<typeof doctor>[0]) {
  await withOllama(run);
  await writeFile(
    join(run.root, 'config.toml'),
    paidToml(run).replace('network = "devnet"', 'network = "mainnet"'),
  );
  const rolePath = join(run.seller, 'role.json');
  const role: unknown = JSON.parse(await readFile(rolePath, 'utf8'));
  assert.ok(role !== null && typeof role === 'object');
  await writeFile(
    rolePath,
    JSON.stringify({ ...role, mint: SOLANA_CHAINS.mainnet.usdc }),
  );
}

const DEVNET_FUNDING = /devnet|faucet/i;

void test('doctor: a mainnet seller is told to fund the fee payer with SOL, without devnet or its faucet', () =>
  scenario({}, async (run) => {
    await mainnetPaidSeller(run);
    const probes = (missing: number, lamports: bigint) => ({
      genesis: async () => SOLANA_CHAINS.mainnet.genesis,
      paymentAccounts: async () => ({ missing, unusable: 0 }),
      feePayerLamports: async () => lamports,
    });
    const unfunded = await doctor(run, ['--online'], {}, probes(1, 0n));
    const payments = line(unfunded.output, 'payments');
    assert.match(
      payments,
      /FAIL\s+payments\s+FEE_PAYER_UNFUNDED\s+.*under 0\.01 SOL.*about 0\.05 SOL/,
    );
    assert.doesNotMatch(payments, DEVNET_FUNDING);
    assert.match(
      unfunded.output,
      /fee payer {2}\S+ {2}\(pays channel transactions once an offer has a price; send it about 0\.05 SOL first\)/,
    );
    const missing = line(
      (await doctor(run, ['--online'], {}, probes(2, 10_000_000n))).output,
      'payments',
    );
    assert.match(
      missing,
      /WARN\s+payments\s+PAYMENT_ACCOUNTS_MISSING\s+.*about 0\.002 SOL each/,
    );
    assert.doesNotMatch(missing, DEVNET_FUNDING);
  }));

void test('doctor: a mainnet paid offer without payment keys is told to fund the fee payer with SOL', () =>
  scenario({ free: true }, async (run) => {
    await mainnetPaidSeller(run);
    const payments = line((await doctor(run)).output, 'payments');
    assert.match(payments, /FAIL\s+payments\s+SELLER_PAYMENT_ROLE_MISSING/);
    assert.match(payments, /fund the fee payer with SOL/);
    assert.doesNotMatch(payments, DEVNET_FUNDING);
  }));

void test('doctor: warns when welcome credit is on and no offer accepts it', (t) =>
  scenario({}, async (run) => {
    await mainnetPaidSeller(run);
    const row = WELCOME_NODES[0];
    const saved = { ...row };
    t.after(() => Object.assign(row, saved));
    const on = { GYBLOS_WELCOME_CREDIT: '1' };
    const credits = async (env = {}) => {
      const { code, output } = await doctor(run, [], env);
      assert.equal(code, 0, output);
      return line(output, 'credits');
    };
    assert.equal(await credits(on), '');
    Object.assign(row, { id: MODEL_IDS.QWEN3_0_6B, node: NODE_ID });
    assert.equal(await credits(), '');
    assert.match(
      await credits(on),
      /WARN\s+credits\s+CREDITS_NOT_ACCEPTED\s+.*\[offers\.promotions\]/,
    );
    await appendFile(
      join(run.root, 'config.toml'),
      '[offers.promotions]\naccepts_gyblos_credits = true\ndaily_budget_usd = "20.00"\n',
    );
    assert.equal(await credits(on), '');
  }));
