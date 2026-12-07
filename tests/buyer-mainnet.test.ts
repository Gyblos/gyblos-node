import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { FREE_BUYER_STARTUP } from '@gyblos/buyer/constants';
import { FreeBuyerStartupError } from '@gyblos/buyer/free-startup';
import { prepareBuyerIdentity } from '@gyblos/buyer/identity';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { checkPaidSellerRequest } from '@gyblos/buyer/session-requirements';
import { DEVNET_GENESIS } from '@gyblos/config';
import { chainForMint, solanaChain } from '@gyblos/config/chain';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import {
  IDENTITY_LOOKUP_KINDS,
  IDENTITY_POLICY_CODES,
} from '@gyblos/core/constants';
import {
  identityRegistry,
  type IdentityRegistry,
} from '@gyblos/identity/registry';
import {
  identityResolutionScope,
  readRegistryIdentity,
} from '@gyblos/identity/resolution';
import {
  buildBuyerInit,
  buyerInitDefaults,
  BuyerInitError,
  initializeBuyer,
} from '@gyblos/node/buyer-init';
import { BUYER_INIT_CODES } from '@gyblos/node/buyer-init-constants';
import {
  buyerChainWithdraw,
  buyerWithdrawPolicy,
} from '@gyblos/node/buyer-withdraw';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { openBuyerIdentityVerifier } from '@gyblos/node/identity-verifier';
import { setupRole, type RoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES, REASONING_LEVELS } from '@gyblos/protocol/constants';

import { readBuyerConfig } from './support/buyer-config';
import { inHome, setupBuyer } from './support/buyer-home';
import { answers, home, owner, role, sellerNodeId } from './support/buyer-init';
import { startFakeRpc } from './support/identity-rpc-fake';

const DEVNET_CHAIN = solanaChain(SOLANA_NETWORKS.DEVNET);
const MAINNET_CHAIN = solanaChain(SOLANA_NETWORKS.MAINNET);

void test('a mint binds the buyer to one chain: mainnet USDC to mainnet, anything else to devnet', () => {
  assert.equal(chainForMint(MAINNET_CHAIN.usdc), MAINNET_CHAIN);
  assert.equal(chainForMint(DEVNET_CHAIN.usdc), DEVNET_CHAIN);
  assert.equal(
    chainForMint('So11111111111111111111111111111111111111112'),
    DEVNET_CHAIN,
  );
});

void test('a mainnet buyer plan asks for mainnet USDC on the mainnet chain and its RPC', () => {
  const defaults = buyerInitDefaults(SOLANA_NETWORKS.MAINNET);
  assert.equal(defaults.rpcUrl, MAINNET_CHAIN.rpcUrl);
  assert.equal(
    defaults.discoveryUrl,
    DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.MAINNET],
  );
  assert.equal(
    buyerInitDefaults().discoveryUrl,
    DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.DEVNET],
  );
  const parsed = parseBuyerSelectionConfig(
    buildBuyerInit({ ...answers(), rpcUrl: defaults.rpcUrl }, 'mainnet'),
  );
  assert.equal(parsed.request.network, MAINNET_CHAIN.caip2);
  assert.equal(parsed.request.asset, MAINNET_CHAIN.usdc);
  assert.deepEqual(parsed.identity, { rpcUrl: MAINNET_CHAIN.rpcUrl });
  assert.equal(buyerInitDefaults().rpcUrl, DEVNET_CHAIN.rpcUrl);
  assert.equal(buildBuyerInit(answers()).request.network, DEVNET_CHAIN.caip2);
});

void test('initialization keeps a home on the chosen network and refuses a role of the other one', async () => {
  const mainnetRole: RoleConfig = {
    ...role(),
    mint: MAINNET_CHAIN.usdc,
    rpcUrl: MAINNET_CHAIN.rpcUrl,
  };
  for (const [network, prepared, accepted] of [
    [SOLANA_NETWORKS.MAINNET, mainnetRole, true],
    [SOLANA_NETWORKS.MAINNET, role(), false],
    [SOLANA_NETWORKS.DEVNET, mainnetRole, false],
  ] as const) {
    const fixture = await home();
    try {
      const run = initializeBuyer(answers(), {
        environment: fixture.environment,
        network,
        prepareRole: async () => prepared,
      });
      if (!accepted) {
        await assert.rejects(
          run,
          (error) =>
            error instanceof BuyerInitError &&
            error.code === BUYER_INIT_CODES.UNAVAILABLE,
        );
        continue;
      }
      await run;
      const saved = parseBuyerSelectionConfig(
        await readBuyerConfig(fixture.path),
      );
      assert.equal(saved.request.network, MAINNET_CHAIN.caip2);
      assert.equal(saved.request.asset, MAINNET_CHAIN.usdc);
    } finally {
      await rm(fixture.directory, { recursive: true, force: true });
    }
  }
});

void test('initialization refuses a role whose RPC serves another network than the chosen one', async () => {
  const mainnetRole: RoleConfig = {
    ...role(),
    mint: MAINNET_CHAIN.usdc,
    rpcUrl: 'https://rpc.invalid/',
  };
  for (const [served, accepted] of [
    [DEVNET_GENESIS, false],
    [MAINNET_CHAIN.genesis, true],
  ] as const) {
    const fixture = await home();
    try {
      const asked: string[] = [];
      const run = initializeBuyer(answers(), {
        environment: fixture.environment,
        network: SOLANA_NETWORKS.MAINNET,
        prepareRole: async () => mainnetRole,
        genesis: async (url) => {
          asked.push(url);
          return served;
        },
      });
      if (accepted) await run;
      else {
        await assert.rejects(
          run,
          (error) =>
            error instanceof BuyerInitError &&
            error.code === BUYER_INIT_CODES.NETWORK,
        );
        await assert.rejects(readFile(fixture.path), { code: 'ENOENT' });
      }
      assert.deepEqual(asked, [mainnetRole.rpcUrl]);
    } finally {
      await rm(fixture.directory, { recursive: true, force: true });
    }
  }
});

void test('a new mainnet USDC role defaults to the mainnet RPC unless GYBLOS_RPC_URL names one', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-mainnet-role-'));
  const saved = {
    home: process.env.GYBLOS_HOME,
    rpc: process.env.GYBLOS_RPC_URL,
  };
  try {
    process.env.GYBLOS_HOME = directory;
    delete process.env.GYBLOS_RPC_URL;
    const created = await setupRole({
      role: P2P_ROLES.BUYER,
      mint: MAINNET_CHAIN.usdc,
    });
    assert.equal(created.rpcUrl, MAINNET_CHAIN.rpcUrl);
    assert.equal(created.mint, MAINNET_CHAIN.usdc);
  } finally {
    if (saved.home === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = saved.home;
    if (saved.rpc === undefined) delete process.env.GYBLOS_RPC_URL;
    else process.env.GYBLOS_RPC_URL = saved.rpc;
    await rm(directory, { recursive: true, force: true });
  }
});

const paidRequest = (network: string, asset: string) =>
  ({
    maxTokens: 100,
    reasoning: REASONING_LEVELS.OFF,
    lowestReasoning: null,
    selection: { modelId: 'custom', variant: null, quantization: null },
    network,
    asset,
  }) as never;
const refusedNetwork = (run: () => void) =>
  assert.throws(
    run,
    (error) =>
      error instanceof FreeBuyerStartupError &&
      error.reason === FREE_BUYER_STARTUP.PAID_NETWORK,
  );

void test('paid admission accepts only the network of the buyer role mint', () => {
  const mainnet = { mint: MAINNET_CHAIN.usdc } as never;
  const devnet = { mint: DEVNET_CHAIN.usdc } as never;
  checkPaidSellerRequest(
    paidRequest(MAINNET_CHAIN.caip2, MAINNET_CHAIN.usdc),
    mainnet,
  );
  checkPaidSellerRequest(
    paidRequest(DEVNET_CHAIN.caip2, DEVNET_CHAIN.usdc),
    devnet,
  );
  refusedNetwork(() =>
    checkPaidSellerRequest(
      paidRequest(DEVNET_CHAIN.caip2, MAINNET_CHAIN.usdc),
      mainnet,
    ),
  );
  refusedNetwork(() =>
    checkPaidSellerRequest(
      paidRequest(MAINNET_CHAIN.caip2, DEVNET_CHAIN.usdc),
      devnet,
    ),
  );
});

function emptyRegistryRpc(genesis: string) {
  const call = <T>(value: T) => ({ send: async () => value });
  return {
    getGenesisHash: () => call(genesis),
    getProgramAccounts: () => call([]),
    getMultipleAccounts: () => call({ value: [] }),
  } as never;
}

void test('identity checks read the registry of the buyer network', async () => {
  const registry: IdentityRegistry = identityRegistry(MAINNET_CHAIN);
  const nodeId = 'ab'.repeat(32);
  const onMainnet = await readRegistryIdentity(
    emptyRegistryRpc(MAINNET_CHAIN.genesis),
    nodeId,
    { registry },
  );
  assert.equal(onMainnet.kind, IDENTITY_LOOKUP_KINDS.MISSING);
  assert.deepEqual(onMainnet.scope, identityResolutionScope(registry));
  assert.equal(
    (
      await readRegistryIdentity(emptyRegistryRpc(DEVNET_GENESIS), nodeId, {
        registry,
      })
    ).kind,
    IDENTITY_LOOKUP_KINDS.UNAVAILABLE,
  );
});

void test('a mainnet buyer verifies sellers in the mainnet 8004 registry', async () => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-mainnet-identity-')),
  );
  try {
    const subject = { nodeId: 'ab'.repeat(32), owner };
    const mainnet = await openBuyerIdentityVerifier(
      { GYBLOS_HOME: join(directory, 'mainnet') },
      emptyRegistryRpc(MAINNET_CHAIN.genesis),
      undefined,
      { chain: MAINNET_CHAIN },
    );
    assert.deepEqual(await mainnet.verify(subject), {
      ok: false,
      code: IDENTITY_POLICY_CODES.NOT_FOUND,
    });
    const devnet = await openBuyerIdentityVerifier(
      { GYBLOS_HOME: join(directory, 'devnet') },
      emptyRegistryRpc(MAINNET_CHAIN.genesis),
    );
    assert.deepEqual(await devnet.verify(subject), {
      ok: false,
      code: IDENTITY_POLICY_CODES.NETWORK,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test('a mainnet buyer selection checks seller identities in the mainnet registry', async () => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), 'gyblos-mainnet-selection-')),
  );
  const rpc = await startFakeRpc(new Map());
  rpc.state.genesisHash = MAINNET_CHAIN.genesis;
  try {
    const verifier = await prepareBuyerIdentity(
      { GYBLOS_HOME: directory },
      {
        ...parseBuyerSelectionConfig(
          buildBuyerInit(answers(), SOLANA_NETWORKS.MAINNET),
        ),
        identity: { rpcUrl: rpc.url },
      },
    );
    assert.ok(verifier);
    assert.deepEqual(await verifier.verify({ nodeId: sellerNodeId, owner }), {
      ok: false,
      code: IDENTITY_POLICY_CODES.NOT_FOUND,
    });
  } finally {
    await rpc.close();
    await rm(directory, { recursive: true, force: true });
  }
});

void test('the withdraw policy of a buyer role is the network of its mint, served by its RPC', async () => {
  const mainnetRole: RoleConfig = {
    ...role(),
    mint: MAINNET_CHAIN.usdc,
    rpcUrl: 'https://rpc.invalid/',
  };
  assert.deepEqual(
    await buyerWithdrawPolicy(mainnetRole, async () => MAINNET_CHAIN.genesis),
    {
      rpcUrl: mainnetRole.rpcUrl,
      policy: { network: MAINNET_CHAIN.caip2, mint: MAINNET_CHAIN.usdc },
    },
  );
  await assert.rejects(
    buyerWithdrawPolicy(mainnetRole, async () => DEVNET_GENESIS),
    { code: NODE_ERROR_CODES.BUYER_PAYMENT_NETWORK_MISMATCH },
  );
});

void test('buyer withdraw on a mainnet role needs a mainnet RPC and recovers with mainnet terms', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-mainnet-withdraw-'));
  try {
    await setupBuyer(directory, MAINNET_CHAIN.usdc);
    const mainnet = JSON.parse(
      await readFile(join(directory, 'buyer', 'role.json'), 'utf8'),
    ) as RoleConfig;
    await inHome(directory, async () => {
      assert.deepEqual(
        await buyerChainWithdraw(async () => MAINNET_CHAIN.genesis)(
          mainnet,
          async () => {},
        ),
        [],
      );
      await assert.rejects(
        buyerChainWithdraw(async () => DEVNET_GENESIS)(mainnet, async () => {}),
        { code: NODE_ERROR_CODES.BUYER_PAYMENT_NETWORK_MISMATCH },
      );
      await assert.rejects(
        buyerChainWithdraw(async () => MAINNET_CHAIN.genesis)(
          { ...mainnet, mint: DEVNET_CHAIN.usdc },
          async () => {},
        ),
        { code: NODE_ERROR_CODES.BUYER_PAYMENT_NETWORK_MISMATCH },
      );
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
