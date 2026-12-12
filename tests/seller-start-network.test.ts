import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { createNode } from '@gyblos/node';
import { sellerChainPayments } from '@gyblos/node/chain-payments';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { loadRole, setupRole } from '@gyblos/node/roles';
import { OFFER_PRICING_KINDS, P2P_ROLES } from '@gyblos/protocol/constants';

import { paidSellerConfiguration } from './support/paid-acceptance-config';
import { paidAcceptanceEngine } from './support/paid-acceptance-engine';
import { offline } from './support/upto-seller-rpc';

const MAINNET = SOLANA_CHAINS.mainnet;
const DEVNET = SOLANA_CHAINS.devnet;

async function withMainnetSeller(run: () => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'gyblos-seller-start-network-'));
  const previous = {
    home: process.env.GYBLOS_HOME,
    config: process.env.GYBLOS_CONFIG,
  };
  process.env.GYBLOS_HOME = join(root, 'home');
  process.env.GYBLOS_CONFIG = join(root, 'config.toml');
  try {
    await setupRole({ role: P2P_ROLES.SELLER, mint: MAINNET.usdc });
    await paidSellerConfiguration(OFFER_PRICING_KINDS.PAID);
    const config = await readFile(process.env.GYBLOS_CONFIG, 'utf8');
    await writeFile(
      process.env.GYBLOS_CONFIG,
      config
        .replace('network = "devnet"', 'network = "mainnet"')
        .replace('publish = true', 'publish = false'),
    );
    await run();
  } finally {
    for (const [key, value] of [
      ['GYBLOS_HOME', previous.home],
      ['GYBLOS_CONFIG', previous.config],
    ] as const)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(root, { recursive: true, force: true });
  }
}

void test('a mainnet seller hands mainnet to payments and refuses payment terms for another network or treasury', () =>
  withMainnetSeller(async () => {
    const role = await loadRole(P2P_ROLES.SELLER);
    const engine = paidAcceptanceEngine();
    const networks: string[] = [];
    for (const change of [
      { network: DEVNET.caip2 },
      { treasury: role.role === P2P_ROLES.SELLER ? role.owner : '' },
    ]) {
      const node = createNode({
        createEngine: () => engine.create(),
        payments: async (sellerRole, context) => {
          networks.push(context.network);
          const real = await sellerChainPayments(
            async () => MAINNET.genesis,
            offline({ genesis: MAINNET.genesis }).rpc,
          )(sellerRole, context);
          return { ...real, description: { ...real.description, ...change } };
        },
      });
      await assert.rejects(node.start(), {
        code: NODE_ERROR_CODES.SELLER_PAYMENT_DESCRIPTION_INVALID,
      });
    }
    assert.deepEqual(networks, ['mainnet', 'mainnet']);
  }));
