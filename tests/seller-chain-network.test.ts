import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import { PROTOCOL_FEE } from '@gyblos/config';
import { gyblosFeeTreasury, SOLANA_CHAINS } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { sellerChainPayments } from '@gyblos/node/chain-payments';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { loadRole, setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { offline } from './support/upto-seller-rpc';

const MAINNET = SOLANA_CHAINS.mainnet;
const DEVNET = SOLANA_CHAINS.devnet;

async function sellerRole(mint: string) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-seller-network-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  await setupRole({ role: P2P_ROLES.SELLER, mint });
  const role = await loadRole(P2P_ROLES.SELLER);
  return {
    role,
    async dispose() {
      if (previous === undefined) delete process.env.GYBLOS_HOME;
      else process.env.GYBLOS_HOME = previous;
      await rm(home, { recursive: true, force: true });
    },
  };
}

void test('a mainnet seller describes mainnet USDC and pays its fee to the mainnet treasury', async (t) => {
  const { role, dispose } = await sellerRole(MAINNET.usdc);
  t.after(dispose);
  assert.ok(role.role === P2P_ROLES.SELLER && role.facilitator);
  const chain = offline({ missing: true, genesis: MAINNET.genesis });
  const payments = await sellerChainPayments(
    async () => MAINNET.genesis,
    chain.rpc,
  )(role, { network: SOLANA_NETWORKS.MAINNET });
  try {
    assert.equal(chain.sent.length, 1);
    assert.deepEqual(payments.description, {
      network: MAINNET.caip2,
      mint: MAINNET.usdc,
      payTo: role.owner,
      feePayer: role.facilitator,
      authorizer: role.authorizer,
      protocolFeeBps: PROTOCOL_FEE.bps,
      treasury: gyblosFeeTreasury(MAINNET.caip2),
    });
  } finally {
    await payments.close();
  }
});

void test('the configured network must be the chain the RPC serves before any account is created', async (t) => {
  const { role, dispose } = await sellerRole(MAINNET.usdc);
  t.after(dispose);
  for (const [network, served] of [
    [SOLANA_NETWORKS.MAINNET, DEVNET.genesis],
    [SOLANA_NETWORKS.DEVNET, MAINNET.genesis],
  ] as const) {
    const chain = offline({ missing: true, genesis: served });
    await assert.rejects(
      sellerChainPayments(async () => served, chain.rpc)(role, { network }),
      { code: NODE_ERROR_CODES.SELLER_PAYMENT_NETWORK_MISMATCH },
    );
    assert.equal(chain.sent.length, 0);
  }
});

void test('a mainnet seller of any token but USDC is refused before any account is created', async (t) => {
  const { role, dispose } = await sellerRole(
    (await generateKeyPairSigner()).address,
  );
  t.after(dispose);
  const chain = offline({ missing: true, genesis: MAINNET.genesis });
  await assert.rejects(
    sellerChainPayments(async () => MAINNET.genesis, chain.rpc)(role, {
      network: SOLANA_NETWORKS.MAINNET,
    }),
    { code: NODE_ERROR_CODES.SELLER_PAYMENT_NETWORK_MISMATCH },
  );
  assert.equal(chain.sent.length, 0);
});
