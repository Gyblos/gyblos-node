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
  'buyer wallet address and buyer quickstart refuse a home without a buyer and print the wallet after init',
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
      const walletBefore = await cliE2eRun(
        ['buyer', 'wallet', 'address'],
        options,
      );
      assert.equal(walletBefore.code, 1);
      assert.match(walletBefore.stderr, /No buyer setup found/);
      const quickstartBefore = await cliE2eRun(
        ['buyer', 'quickstart'],
        options,
      );
      assert.equal(quickstartBefore.code, 1);
      assert.match(quickstartBefore.stderr, /No buyer setup found/);

      const init = await cliE2eRun(['buyer', 'init', '--json'], options);
      assert.equal(init.code, 0, init.stderr || init.stdout);
      const wallet = await buyerWallet(workspace);

      const address = await cliE2eRun(
        ['buyer', 'wallet', 'address', '--json'],
        options,
      );
      assert.equal(address.code, 0, address.stderr || address.stdout);
      assert.deepEqual(JSON.parse(address.stdout), { address: wallet });

      const human = await cliE2eRun(['buyer', 'wallet', 'address'], options);
      assert.equal(human.code, 0, human.stderr || human.stdout);
      assert.match(human.stdout, new RegExp(`Address: ${wallet}`));

      const bare = await cliE2eRun(['buyer', 'wallet'], options);
      assert.equal(bare.code, 1);
      assert.match(bare.stderr, /Usage: gyblos buyer wallet address/);
      const unknown = await cliE2eRun(['buyer', 'wallet', 'bogus'], options);
      assert.equal(unknown.code, 1);
      const badFlag = await cliE2eRun(
        ['buyer', 'wallet', 'address', '--bogus'],
        options,
      );
      assert.equal(badFlag.code, 1);
      const extra = await cliE2eRun(
        ['buyer', 'wallet', 'address', 'extra'],
        options,
      );
      assert.equal(extra.code, 1);
    } finally {
      await rpc.close();
      await workspace.close();
    }
  },
);

void test(
  'buyer quickstart shows an empty balance with funding instructions and a funded balance with next steps',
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

      const empty = await cliE2eRun(['buyer', 'quickstart'], options);
      assert.equal(empty.code, 1);
      assert.match(empty.stdout, new RegExp(`Address: ${wallet}`));
      assert.match(empty.stdout, /No USDC balance detected/);

      const emptyJson = await cliE2eRun(
        ['buyer', 'quickstart', '--json'],
        options,
      );
      assert.equal(emptyJson.code, 0, emptyJson.stderr || emptyJson.stdout);
      const emptyDocument = JSON.parse(emptyJson.stdout) as {
        address: string;
        balance: { usdcAtomic: string; solLamports: string } | null;
        dryRun: boolean;
        freeOnly: boolean;
      };
      assert.equal(emptyDocument.address, wallet);
      assert.equal(emptyDocument.balance?.usdcAtomic, '0');
      assert.equal(emptyDocument.freeOnly, false);

      const freeOnly = await cliE2eRun(
        ['buyer', 'quickstart', '--free-only'],
        options,
      );
      assert.equal(freeOnly.code, 0, freeOnly.stderr || freeOnly.stdout);
      assert.match(freeOnly.stdout, /free models only/);
      assert.match(freeOnly.stdout, /Next steps/);

      account = walletAccount(wallet);
      const funded = await cliE2eRun(['buyer', 'quickstart'], options);
      assert.equal(funded.code, 0, funded.stderr || funded.stdout);
      assert.match(funded.stdout, /1\.234567 USDC/);
      assert.match(funded.stdout, /Next steps/);

      const fundedJson = await cliE2eRun(
        ['buyer', 'quickstart', '--json'],
        options,
      );
      assert.equal(fundedJson.code, 0, fundedJson.stderr || fundedJson.stdout);
      const fundedDocument = JSON.parse(fundedJson.stdout) as {
        balance: { usdcAtomic: string; solLamports: string } | null;
      };
      assert.equal(fundedDocument.balance?.usdcAtomic, '1234567');
      assert.equal(fundedDocument.balance?.solLamports, '2000000000');

      const badFlag = await cliE2eRun(
        ['buyer', 'quickstart', '--bogus'],
        options,
      );
      assert.equal(badFlag.code, 1);
      assert.match(badFlag.stderr, /Usage: gyblos buyer quickstart/);
      const positional = await cliE2eRun(
        ['buyer', 'quickstart', 'extra'],
        options,
      );
      assert.equal(positional.code, 1);
    } finally {
      await rpc.close();
      await workspace.close();
    }
  },
);
