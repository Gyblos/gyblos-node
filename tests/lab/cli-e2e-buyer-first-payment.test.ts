import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import type { BuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';

import { CLI_E2E, CLI_E2E_ENV } from '../support/cli-e2e-constants';
import { genesisRpc } from '../support/cli-e2e-genesis-rpc';
import {
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eListed } from '../support/cli-e2e-listed';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

type Seller = Awaited<ReturnType<CliE2eHost['seller']>>;

async function closingText(answers: readonly string[]) {
  const workspace = await createAcceptanceWorkspace();
  const rpc = await genesisRpc(solanaChain(SOLANA_NETWORKS.MAINNET).genesis);
  try {
    const init = await cliE2eRun(['buyer', 'init'], {
      cwd: workspace.root,
      env: cliE2eEnvironment({
        ...workspace.environment,
        GYBLOS_RPC_URL: rpc.url,
        [CLI_E2E_ENV.terminal]: '1',
      }),
      answers,
    });
    assert.equal(init.code, 0, init.stderr);
    return init.stdout.split('Buyer settings saved privately.')[1]!;
  } finally {
    await rpc.close();
    await workspace.close();
  }
}

function freshSettings(host: CliE2eHost, seller?: Seller) {
  return (config: BuyerSelectionConfig) => {
    config.request.maxAtomic = '0';
    config.request.priceCeilings = {
      inputAtomicPerMtok: '0',
      outputAtomicPerMtok: '0',
    };
    if (seller) return;
    delete config.pinnedNodeId;
    config.sellers = [];
    config.discovery = {
      baseUrl: host.index.baseUrl,
      maxPages: BUYER_DISCOVERY.maxPages,
      open: true,
    };
  };
}

for (const named of [false, true])
  void test(
    `the commands buyer init names for paying lead to a paid answer from ${named ? 'the named seller' : 'any seller'}`,
    { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.caseMs },
    async () => {
      const host = await cliE2eHost();
      try {
        const seller = await host.seller(undefined, CLI_E2E_PRICES.LOW);
        const closing = await closingText(
          named ? [seller.role.nodeId, seller.role.owner, 'y'] : ['', 'y'],
        );
        const commands = [...closing.matchAll(/`gyblos ([^`]+)`/g)].map(
          ([, command]) => command!.split(' '),
        );
        assert.deepEqual(
          commands.map((command) => command.slice(0, 2).join(' ')),
          [
            'buyer balance',
            'buyer setup',
            'buyer max',
            ...(named ? [] : ['buyer auto']),
            'buyer login',
            'buyer chat',
          ],
        );
        const buyer = await host.buyer(
          [seller],
          freshSettings(host, named ? seller : undefined),
        );
        await cliE2eListed(host, seller);
        const funded = await buyer.balance();
        const [balance, ...rest] = commands;
        const shown = await buyer.run(balance!);
        assert.equal(shown.code, 0, shown.stderr);
        assert.ok(shown.stdout.includes(`Wallet: ${buyer.role.buyer}\n`));
        for (const command of rest.filter(([, verb]) =>
          ['max', 'auto'].includes(verb!),
        )) {
          const saved = await buyer.run(command);
          assert.equal(saved.code, 0, saved.stderr);
        }
        assert.equal(closing.includes('edit input_usdc_per_mtok'), named);
        if (named)
          await writeFile(
            buyer.configPath,
            (await readFile(buyer.configPath, 'utf8'))
              .replace(
                /^input_usdc_per_mtok = "0"$/m,
                'input_usdc_per_mtok = "5"',
              )
              .replace(
                /^output_usdc_per_mtok = "0"$/m,
                'output_usdc_per_mtok = "10"',
              ),
          );
        const chat = await buyer.run(rest.at(-1)!, ['synthetic question']);
        assert.equal(chat.code, 0, chat.stderr);
        assert.equal(seller.generations(), 1, chat.stdout + chat.stderr);
        const [channel] = await buyer.pool();
        assert.equal(channel?.stored?.snapshot?.cumulativeAtomic, '8');
        assert.equal(await buyer.balance(), funded - 1_000_000n);
        assert.equal(host.externalBlocked(), false);
      } finally {
        await host.close();
      }
    },
  );
