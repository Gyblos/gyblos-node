import assert from 'node:assert/strict';
import test from 'node:test';

import {
  address,
  getAddressEncoder,
  getProgramDerivedAddress,
} from '@solana/kit';
import {
  MAINNET_RPC_URL,
  DEVNET_RPC_URL as SDK_DEVNET_RPC_URL,
  SOLANA_DEVNET_CAIP2,
  SOLANA_MAINNET_CAIP2,
  SOLANA_TESTNET_CAIP2,
  USDC_DEVNET_ADDRESS,
  USDC_MAINNET_ADDRESS,
} from '@x402/svm';
import { UPTO_PROGRAM } from 'x402-upto-metered';

import {
  chainForCaip2,
  gyblosFeeTreasury,
  SOLANA_CHAINS,
  solanaChain,
} from '@gyblos/config/chain';
import {
  CHANNEL_PROGRAM,
  DEVNET,
  DEVNET_GENESIS,
  DEVNET_GYBLOS_TREASURY,
  DEVNET_RPC_URL,
  DEVNET_TREASURY_OWNER,
  DEVNET_USDC,
  MAINNET,
  MAINNET_GYBLOS_TREASURY,
  MAINNET_RPC_URL as MAINNET_RPC_FACT,
  MAINNET_TREASURY_OWNER,
  MAINNET_USDC,
  SOLANA_NETWORKS,
  SOLANA_PINNED_PRICE_MINTS,
} from '@gyblos/config/network';

void test('each network takes its CAIP-2, USDC mint and default RPC from the SDK', () => {
  const devnet = solanaChain(SOLANA_NETWORKS.DEVNET);
  const mainnet = solanaChain(SOLANA_NETWORKS.MAINNET);
  assert.equal(devnet.caip2, SOLANA_DEVNET_CAIP2);
  assert.equal(devnet.usdc, USDC_DEVNET_ADDRESS);
  assert.equal(devnet.rpcUrl, SDK_DEVNET_RPC_URL);
  assert.equal(mainnet.caip2, SOLANA_MAINNET_CAIP2);
  assert.equal(mainnet.usdc, USDC_MAINNET_ADDRESS);
  assert.equal(mainnet.rpcUrl, MAINNET_RPC_URL);
  assert.equal(mainnet.genesis, '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d');
  for (const chain of [devnet, mainnet]) {
    assert.equal(chain.caip2, `solana:${chain.genesis.slice(0, 32)}`);
    assert.equal(chain.channelProgram, UPTO_PROGRAM.id);
  }
  assert.deepEqual(
    [devnet.caip2, devnet.genesis, devnet.usdc, devnet.rpcUrl],
    [DEVNET, DEVNET_GENESIS, DEVNET_USDC, DEVNET_RPC_URL],
  );
  assert.equal(devnet.channelProgram, CHANNEL_PROGRAM);
});

void test('the Gyblos fee treasury is chosen by network and refused where none is configured', () => {
  assert.equal(gyblosFeeTreasury(SOLANA_DEVNET_CAIP2), DEVNET_GYBLOS_TREASURY);
  assert.equal(
    gyblosFeeTreasury(SOLANA_MAINNET_CAIP2),
    '4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy',
  );
  assert.equal(
    MAINNET_GYBLOS_TREASURY,
    gyblosFeeTreasury(SOLANA_MAINNET_CAIP2),
  );
  for (const network of [SOLANA_TESTNET_CAIP2, 'solana:unknown', ''])
    assert.equal(gyblosFeeTreasury(network), undefined);
  assert.notEqual(
    gyblosFeeTreasury(SOLANA_DEVNET_CAIP2),
    UPTO_PROGRAM.treasuryOwners.devnet,
  );
  assert.notEqual(
    gyblosFeeTreasury(SOLANA_MAINNET_CAIP2),
    UPTO_PROGRAM.treasuryOwners.mainnet,
  );
  assert.equal(DEVNET_TREASURY_OWNER, UPTO_PROGRAM.treasuryOwners.devnet);
});

void test('the Worker-safe mainnet facts match the SDK and the mainnet chain', () => {
  assert.deepEqual(
    [MAINNET, MAINNET_USDC, MAINNET_RPC_FACT],
    [SOLANA_MAINNET_CAIP2, USDC_MAINNET_ADDRESS, MAINNET_RPC_URL],
  );
  assert.equal(MAINNET_TREASURY_OWNER, UPTO_PROGRAM.treasuryOwners.mainnet);
});

void test('each network pins the mints a catalog may be priced in', () => {
  assert.deepEqual(SOLANA_PINNED_PRICE_MINTS[SOLANA_NETWORKS.DEVNET], []);
  assert.deepEqual(SOLANA_PINNED_PRICE_MINTS[SOLANA_NETWORKS.MAINNET], [
    USDC_MAINNET_ADDRESS,
  ]);
  for (const network of [SOLANA_NETWORKS.DEVNET, SOLANA_NETWORKS.MAINNET]) {
    const chain = solanaChain(network);
    assert.equal(
      chain.anyMint,
      SOLANA_PINNED_PRICE_MINTS[network].length === 0,
    );
    if (!chain.anyMint)
      assert.deepEqual(SOLANA_PINNED_PRICE_MINTS[network], [chain.usdc]);
  }
});

void test('a CAIP-2 maps back to its chain and an unsupported one to none', () => {
  assert.equal(chainForCaip2(SOLANA_DEVNET_CAIP2), SOLANA_CHAINS.devnet);
  assert.equal(chainForCaip2(SOLANA_MAINNET_CAIP2), SOLANA_CHAINS.mainnet);
  assert.equal(chainForCaip2(SOLANA_TESTNET_CAIP2), undefined);
  assert.equal(chainForCaip2('devnet'), undefined);
});

void test('the 8004 registry accounts are pinned per network and derive from their program', async () => {
  assert.deepEqual(solanaChain(SOLANA_NETWORKS.MAINNET).identityRegistry, {
    program: '8oo4dC4JvBLwy5tGgiH3WwK4B9PWxL9Z4XjA2jzkQMbQ',
    rootConfig: 'FkmKMw5a8HfE733zJ1qCaLVNR7iMFFhEU5dHWxkfBCue',
    registryConfig: 'BXnjUb5ZqEXovwTCrRzh6JPRxFydprLERJV2JJyCFZUz',
    collection: 'DbjsWo7iUs7QZyJxLgNyVxvAAjQZCXroJHoGok8h8Umg',
  });
  assert.deepEqual(solanaChain(SOLANA_NETWORKS.DEVNET).identityRegistry, {
    program: '8oo4J9tBB3Hna1jRQ3rWvJjojqM5DYTDJo5cejUuJy3C',
    rootConfig: 'GGQfKNpXq8HchNxecLfXi8D7xz9PDppdPAPgr5Fx4Nvd',
    registryConfig: 'Djy4TKPvFyEumcVTDCqJUHWErKqcaeRj4ULWwaPkedor',
    collection: '6CTyGPcn8dMwKEqgtvx2XCpkGUd7uqCVK6937RSM5bhA',
  });
  for (const network of Object.values(SOLANA_NETWORKS)) {
    const registry = solanaChain(network).identityRegistry;
    const programAddress = address(registry.program);
    const [rootConfig] = await getProgramDerivedAddress({
      programAddress,
      seeds: ['root_config'],
    });
    const [registryConfig] = await getProgramDerivedAddress({
      programAddress,
      seeds: [
        'registry_config',
        getAddressEncoder().encode(address(registry.collection)),
      ],
    });
    assert.equal(rootConfig, registry.rootConfig);
    assert.equal(registryConfig, registry.registryConfig);
  }
});
