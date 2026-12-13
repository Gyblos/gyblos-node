// The daemon's devnet payment server is built from the seller role: its payout, fee payer and authorizer
// keys, the network fee and the role's private payments directory, and only once the token accounts
// a claim pays into exist. Ephemeral role files in a temporary home; the RPC is a double.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { generateKeyPairSigner } from '@solana/kit';

import {
  DEVNET,
  DEVNET_GENESIS,
  DEVNET_GYBLOS_TREASURY,
  PROTOCOL_FEE,
} from '@gyblos/config';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { sellerChainPayments } from '@gyblos/node/chain-payments';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { loadRole, setupRole } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { offline } from './support/upto-seller-rpc';

async function withHome(run: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-seller-chain-'));
  const previous = process.env.GYBLOS_HOME;
  process.env.GYBLOS_HOME = home;
  try {
    await run(home);
  } finally {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(home, { recursive: true, force: true });
  }
}

const address = async () => (await generateKeyPairSigner()).address;
const ON_DEVNET = { network: SOLANA_NETWORKS.DEVNET };

void test('a new seller prepares channel payout accounts for its own keys and fee', () =>
  withHome(async () => {
    await setupRole({
      role: P2P_ROLES.SELLER,
      mint: await address(),
    });
    const role = await loadRole(P2P_ROLES.SELLER);
    assert.ok(role.role === P2P_ROLES.SELLER && role.facilitator);
    const chain = offline({ missing: true });
    const payments = await sellerChainPayments(
      async () => DEVNET_GENESIS,
      chain.rpc,
    )(role, ON_DEVNET);
    try {
      assert.equal(chain.sent.length, 1);
      assert.deepEqual(payments.description, {
        network: DEVNET,
        mint: role.mint,
        payTo: role.owner,
        feePayer: role.facilitator,
        authorizer: role.authorizer,
        protocolFeeBps: PROTOCOL_FEE.bps,
        treasury: DEVNET_GYBLOS_TREASURY,
      });
    } finally {
      await payments.close();
    }
  }));

void test('a seller role without payment fields (earlier free setup) cannot sell paid', () =>
  withHome(async () => {
    await setupRole({ role: P2P_ROLES.SELLER, mint: await address() });
    const loaded = await loadRole(P2P_ROLES.SELLER);
    if (loaded.role !== P2P_ROLES.SELLER) throw new Error('unexpected role');
    const { authorizer, facilitator, payTo, ...role } = loaded;
    void [authorizer, facilitator, payTo];
    await assert.rejects(
      sellerChainPayments(async () => DEVNET_GENESIS, offline().rpc)(
        role,
        ON_DEVNET,
      ),
      (error) =>
        error instanceof NodeError &&
        error.code === NODE_ERROR_CODES.SELLER_PAYMENT_ROLE_MISSING,
    );
  }));

void test('a role whose RPC is not devnet, or cannot answer, never opens payments', () =>
  withHome(async () => {
    await setupRole({
      role: P2P_ROLES.SELLER,
      mint: await address(),
    });
    const role = await loadRole(P2P_ROLES.SELLER);
    for (const genesis of [
      async () => 'MainnetGenesisHash11111111111111111111111111',
      async () => {
        throw new Error('rpc down');
      },
    ])
      await assert.rejects(
        sellerChainPayments(genesis, offline().rpc)(role, ON_DEVNET),
        (error) =>
          error instanceof NodeError &&
          error.code === NODE_ERROR_CODES.SELLER_PAYMENT_NETWORK_MISMATCH,
      );
    // Nothing was opened: the payments directory holds no ledger lock.
    const payments = await sellerChainPayments(
      async () => DEVNET_GENESIS,
      offline().rpc,
    )(role, ON_DEVNET);
    await payments.close();
  }));

void test('a seller whose payout, fee or fee payer token account cannot be created does not start', () =>
  withHome(async () => {
    await setupRole({
      role: P2P_ROLES.SELLER,
      mint: await address(),
    });
    const role = await loadRole(P2P_ROLES.SELLER);
    await assert.rejects(
      sellerChainPayments(
        async () => DEVNET_GENESIS,
        offline({ missing: true, refuse: true }).rpc,
      )(role, ON_DEVNET),
      (error) =>
        error instanceof NodeError &&
        error.code === NODE_ERROR_CODES.SELLER_PAYMENT_ACCOUNTS_UNAVAILABLE,
    );
    // Nothing was left open: the payments directory holds no ledger lock.
    await (
      await sellerChainPayments(async () => DEVNET_GENESIS, offline().rpc)(
        role,
        ON_DEVNET,
      )
    ).close();
  }));

void test('a changed seller fee payer is refused before preparing any payout account', () =>
  withHome(async () => {
    await setupRole({ role: P2P_ROLES.SELLER, mint: await address() });
    const role = await loadRole(P2P_ROLES.SELLER);
    assert.ok(role.role === P2P_ROLES.SELLER && role.facilitator);
    const chain = offline({ missing: true });
    await assert.rejects(
      sellerChainPayments(async () => DEVNET_GENESIS, chain.rpc)(
        { ...role, facilitator: await address() },
        ON_DEVNET,
      ),
      { code: NODE_ERROR_CODES.SELLER_PAYMENT_DESCRIPTION_INVALID },
    );
    assert.equal(chain.sent.length, 0);
  }));
