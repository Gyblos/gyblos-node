import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { MAINNET_USDC, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { parseRoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { genesisRpc } from '../support/cli-e2e-genesis-rpc';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';

interface Envelope {
  ok: boolean;
  code?: string;
  data?: { command: string; maxAtomic?: string };
}

void test(
  'buyer max saves the spending maximum and buyer balance refuses without a buyer home or readable balances',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const rpc = await genesisRpc(solanaChain(SOLANA_NETWORKS.MAINNET).genesis);
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          ...workspace.environment,
          GYBLOS_RPC_URL: rpc.url,
        }),
      };
      const balanceBeforeInit = await cliE2eRun(['buyer', 'balance'], options);
      assert.equal(balanceBeforeInit.code, 1);
      assert.match(
        balanceBeforeInit.stderr,
        /^No buyer settings found in this home\. Run `gyblos buyer init` first\. It keeps a wallet and payment records that are already here\.$/m,
      );
      const maxBeforeInit = await cliE2eRun(
        ['buyer', 'max', '0.5', '--json'],
        options,
      );
      assert.equal(maxBeforeInit.code, 1);
      assert.equal((JSON.parse(maxBeforeInit.stdout) as Envelope).ok, false);

      const init = await cliE2eRun(['buyer', 'init', '--json'], options);
      assert.equal(init.code, 0, init.stderr || init.stdout);

      const saved = await cliE2eRun(['buyer', 'max', '0.5', '--json'], options);
      assert.equal(saved.code, 0, saved.stderr || saved.stdout);
      const document = JSON.parse(saved.stdout) as Envelope;
      assert.equal(document.ok, true);
      assert.equal(document.data?.command, 'max');
      assert.equal(document.data?.maxAtomic, '500000');

      const human = await cliE2eRun(['buyer', 'max', '0.25'], options);
      assert.equal(human.code, 0, human.stderr || human.stdout);
      assert.match(
        human.stdout,
        /Spending maximum per answer saved: 0\.25 USDC\./,
      );

      const usage = await cliE2eRun(
        ['buyer', 'max', '1', '2', '--json'],
        options,
      );
      assert.equal(usage.code, 1);
      const refused = JSON.parse(usage.stdout) as Envelope;
      assert.equal(refused.ok, false);
      assert.equal(refused.code, 'CLI_USAGE');

      const unreadable = await cliE2eRun(['buyer', 'balance'], options);
      assert.equal(unreadable.code, 1);
      assert.match(
        unreadable.stderr,
        /Could not read the buyer's USDC balance from the RPC/,
      );
      const unreadableJson = await cliE2eRun(
        ['buyer', 'balance', '--json'],
        options,
      );
      assert.equal(unreadableJson.code, 1);
      const failed = JSON.parse(unreadableJson.stdout) as Envelope;
      assert.equal(failed.ok, false);
      assert.equal(failed.code, 'CLI_REMOTE_FAILED');
    } finally {
      await rpc.close();
      await workspace.close();
    }
  },
);

interface BalanceDocument {
  ok: boolean;
  data?: { wallet: string; usdcAtomic: string; solLamports: string };
}

async function buyerWallet(workspace: { environment: Record<string, string> }) {
  const role = parseRoleConfig(
    JSON.parse(
      await readFile(
        rolePathIn(
          workspace.environment,
          P2P_ROLES.BUYER,
          ROLE_FILES.roleConfig,
        ),
        'utf8',
      ),
    ),
  );
  if (role.role !== P2P_ROLES.BUYER)
    throw new Error('the buyer role is missing');
  return role.buyer;
}

function walletAccount(owner: string) {
  return {
    lamports: 2_000_000_000,
    executable: false,
    owner: TOKEN_PROGRAM_ADDRESS,
    data: {
      program: 'spl-token',
      parsed: {
        type: 'account',
        info: {
          owner,
          mint: MAINNET_USDC,
          state: 'initialized',
          tokenAmount: { amount: '1234567' },
        },
      },
    },
  };
}

void test(
  'buyer balance prints the wallet USDC and SOL that the RPC reports',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const genesis = solanaChain(SOLANA_NETWORKS.MAINNET).genesis;
    let account: unknown = null;
    const rpc = await genesisRpc(genesis, (method) =>
      method === 'getAccountInfo'
        ? { context: { slot: 1 }, value: account }
        : genesis,
    );
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          ...workspace.environment,
          GYBLOS_RPC_URL: rpc.url,
        }),
      };
      const init = await cliE2eRun(['buyer', 'init', '--json'], options);
      assert.equal(init.code, 0, init.stderr || init.stdout);
      const wallet = await buyerWallet(workspace);
      account = walletAccount(wallet);

      const balance = await cliE2eRun(['buyer', 'balance', '--json'], options);
      assert.equal(balance.code, 0, balance.stderr || balance.stdout);
      const document = JSON.parse(balance.stdout) as BalanceDocument;
      assert.equal(document.ok, true);
      assert.equal(document.data?.wallet, wallet);
      assert.equal(document.data?.usdcAtomic, '1234567');
      assert.equal(document.data?.solLamports, '2000000000');
    } finally {
      await rpc.close();
      await workspace.close();
    }
  },
);

void test(
  'buyer balance reads zero when the wallet has no USDC account and no SOL account',
  { timeout: CLI_E2E.caseMs },
  async () => {
    const workspace = await createAcceptanceWorkspace();
    const genesis = solanaChain(SOLANA_NETWORKS.MAINNET).genesis;
    const rpc = await genesisRpc(genesis, (method) =>
      method === 'getAccountInfo'
        ? { context: { slot: 1 }, value: null }
        : genesis,
    );
    try {
      const options = {
        cwd: workspace.root,
        env: cliE2eEnvironment({
          ...workspace.environment,
          GYBLOS_RPC_URL: rpc.url,
        }),
      };
      const init = await cliE2eRun(['buyer', 'init', '--json'], options);
      assert.equal(init.code, 0, init.stderr || init.stdout);

      const balance = await cliE2eRun(['buyer', 'balance', '--json'], options);
      assert.equal(balance.code, 0, balance.stderr || balance.stdout);
      const document = JSON.parse(balance.stdout) as BalanceDocument;
      assert.equal(document.ok, true);
      assert.equal(document.data?.usdcAtomic, '0');
      assert.equal(document.data?.solLamports, '0');
    } finally {
      await rpc.close();
      await workspace.close();
    }
  },
);
