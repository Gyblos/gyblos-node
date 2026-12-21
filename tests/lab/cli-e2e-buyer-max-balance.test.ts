import assert from 'node:assert/strict';
import { test } from 'node:test';

import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';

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
        /^Run `gyblos buyer init` first\.$/m,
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
