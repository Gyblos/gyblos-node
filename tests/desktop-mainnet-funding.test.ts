import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DEVNET,
  DEVNET_USDC,
  MAINNET,
  MAINNET_GENESIS,
  MAINNET_USDC,
} from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import { parseBuyerFunding } from '@gyblos/desktop/funding-model';
import { localFundingRole } from '@gyblos/node/buyer-funding';
import {
  buyerSolBalance,
  buyerUsdcBalance,
} from '@gyblos/payments-upto/buyer-funding';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { setupBuyer } from './support/buyer-home';
import { home } from './support/buyer-init';
import { devnetUsdcBalance } from './support/desktop-network';

const payer = '11111111111111111111111111111111';

function mainnetPolicy() {
  return {
    version: BUYER_API.VERSION,
    policyId: '00000000-0000-4000-8000-000000000002',
    network: MAINNET,
    payer,
    mint: MAINNET_USDC,
    model: 'qwen',
    maxTokens: 256,
    maxAtomic: '0',
  };
}

function rpc(genesis: string, accounts: Record<string, unknown>) {
  return async (_url: string, init: RequestInit) => {
    const request = JSON.parse(String(init.body)) as {
      id: string;
      method: string;
      params: unknown[];
    };
    const result =
      request.method === 'getGenesisHash'
        ? genesis
        : {
            context: { slot: 12 },
            value: accounts[String(request.params[0])] ?? null,
          };
    return Response.json({ jsonrpc: '2.0', id: request.id, result });
  };
}

void test('mainnet balances are read only from a mainnet RPC', async () => {
  const usdc = {
    owner: TOKEN_PROGRAM_ADDRESS,
    executable: false,
    lamports: 2039280,
    data: {
      program: 'spl-token',
      parsed: {
        type: 'account',
        info: {
          owner: payer,
          mint: MAINNET_USDC,
          state: 'initialized',
          tokenAmount: { amount: '600000', decimals: 6 },
        },
      },
    },
  };
  const wallet = {
    owner: payer,
    executable: false,
    lamports: 5000000,
    data: ['', 'base64'],
  };
  const { uptoTokenAccount } = await import('x402-upto-metered');
  const account = await uptoTokenAccount(
    payer,
    MAINNET_USDC,
    TOKEN_PROGRAM_ADDRESS,
  );
  const mainnet = rpc(MAINNET_GENESIS, { [account]: usdc, [payer]: wallet });
  assert.equal(
    await buyerUsdcBalance(payer, 'https://rpc.invalid', MAINNET_USDC, mainnet),
    '600000',
  );
  assert.equal(
    await devnetUsdcBalance(payer, 'https://rpc.invalid', mainnet),
    null,
  );
  assert.equal(
    await buyerSolBalance(payer, 'https://rpc.invalid', MAINNET_USDC, mainnet),
    '5000000',
  );
  assert.equal(
    await buyerSolBalance(
      payer,
      'https://rpc.invalid',
      MAINNET_USDC,
      rpc(MAINNET_GENESIS, {}),
    ),
    '0',
  );
  assert.equal(
    await buyerSolBalance(payer, 'https://rpc.invalid', DEVNET_USDC, mainnet),
    null,
  );
});

void test('mainnet funding has no faucet and reports the SOL balance for fees', async () => {
  const actions: string[] = [];
  const event = { sender: {}, senderFrame: {} };
  const service = fundingHandlers({
    accepts: () => true,
    fundable: async () => true,
    policy: mainnetPolicy,
    rpcUrl: async () => 'https://rpc.invalid',
    balance: async (_payer, _url, mint) => (mint === MAINNET_USDC ? '7' : null),
    lamports: async () => '5000',
    resolveOffer: async () => undefined,
    remaining: async () => ({ blocker: null, channelRemainingAtomic: null }),
    copy: (text) => {
      actions.push(text);
    },
    open: async (url) => {
      actions.push(url);
    },
  });
  const funding = await service.balance(event, []);
  assert.equal(funding?.network, MAINNET);
  assert.equal(funding?.balanceAtomic, '7');
  assert.equal(funding?.faucetAvailable, false);
  assert.equal(funding?.solLamports, '5000');
  assert.deepEqual(parseBuyerFunding(funding), funding);
  assert.equal(await service.faucet(event, [payer]), false);
  assert.equal(await service.copy(event, [payer]), true);
  assert.deepEqual(actions, [payer]);
  assert.equal(parseBuyerFunding({ ...funding, faucetAvailable: true }), null);
  assert.equal(parseBuyerFunding({ ...funding, network: DEVNET }), null);
});

void test('the local mainnet buyer role backs mainnet funding observations', async () => {
  const f = await home();
  const buyer = await setupBuyer(f.environment.GYBLOS_HOME, MAINNET_USDC);
  const found = await localFundingRole(f.environment, {
    ...mainnetPolicy(),
    payer: buyer,
  });
  assert.equal(found?.mint, MAINNET_USDC);
  assert.equal(
    await localFundingRole(f.environment, {
      ...mainnetPolicy(),
      payer: buyer,
      network: DEVNET,
    }),
    null,
  );
});
