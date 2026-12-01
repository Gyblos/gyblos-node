import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { SOLANA_CHAINS } from '@gyblos/config/chain';

import {
  doctor,
  line,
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
