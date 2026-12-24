import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import { MAINNET_USDC, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { TOKEN_PROGRAM_ADDRESS } from '@gyblos/config/solana-programs';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { atomicToUsdc } from '@gyblos/node/node-config-price';
import { parseRoleConfig } from '@gyblos/node/roles';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E } from '../support/cli-e2e-constants';
import { genesisRpc } from '../support/cli-e2e-genesis-rpc';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
} from '../support/cli-e2e-host';
import { cliE2eEnvironment, cliE2eRun } from '../support/cli-e2e-process';
import { answered, engineThatStalls, stream } from '../support/cli-e2e-stop';
import { NATIVE_CAPABILITY } from '../support/native-runtime';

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

interface Envelope {
  ok: boolean;
  code?: string;
  data?: {
    address?: string;
    network?: string | null;
    balance?: { usdcAtomic?: string; solLamports?: string } | null;
    openChannelsAtomic?: string | null;
    needsMax?: boolean;
    needsPriceLimits?: boolean;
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
      const addressDocument = JSON.parse(address.stdout) as Envelope;
      assert.equal(addressDocument.ok, true);
      assert.equal(addressDocument.data?.address, wallet);
      assert.equal(addressDocument.data?.network, 'mainnet');

      const human = await cliE2eRun(['buyer', 'wallet', 'address'], options);
      assert.equal(human.code, 0, human.stderr || human.stdout);
      assert.match(human.stdout, new RegExp(`Address: ${wallet}`));
      assert.match(human.stdout, /Network: Solana mainnet/);
      assert.ok(
        !human.stdout.includes('copied to clipboard'),
        'the E2E child must not touch the clipboard',
      );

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
  'buyer quickstart shows an empty wallet with funding guidance and a funded wallet with the connect steps',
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
      assert.equal(empty.code, 0, empty.stderr || empty.stdout);
      assert.match(empty.stdout, new RegExp(`Address: ${wallet}`));
      assert.match(empty.stdout, /Network: Solana mainnet/);
      assert.match(
        empty.stdout,
        /Your wallet has no USDC\. Free answers need no money\./,
      );
      assert.match(
        empty.stdout,
        /To pay for answers, send USDC on Solana mainnet to:/,
      );
      assert.match(empty.stdout, /gyblos buyer max 0\.10/);
      assert.match(empty.stdout, /gyblos buyer auto/);
      assert.match(empty.stdout, /Set the highest prices you accept/);
      assert.match(empty.stdout, /Next steps/);
      assert.match(empty.stdout, /gyblos buyer login/);
      assert.match(empty.stdout, /gyblos buyer keys create my-key --limit 5/);
      assert.match(empty.stdout, /GYBLOS_API_KEY/);
      assert.match(
        empty.stdout,
        /gyblos buyer agent codex --write --token-env GYBLOS_API_KEY/,
      );
      assert.ok(
        !empty.stdout.includes('copied to clipboard'),
        'the E2E child must not touch the clipboard',
      );

      const emptyJson = await cliE2eRun(
        ['buyer', 'quickstart', '--json'],
        options,
      );
      assert.equal(emptyJson.code, 0, emptyJson.stderr || emptyJson.stdout);
      const emptyDocument = JSON.parse(emptyJson.stdout) as Envelope;
      assert.equal(emptyDocument.ok, true);
      assert.equal(emptyDocument.data?.address, wallet);
      assert.equal(emptyDocument.data?.network, 'mainnet');
      assert.equal(emptyDocument.data?.balance?.usdcAtomic, '0');
      assert.equal(emptyDocument.data?.openChannelsAtomic, '0');

      account = walletAccount(wallet);
      const funded = await cliE2eRun(['buyer', 'quickstart'], options);
      assert.equal(funded.code, 0, funded.stderr || funded.stdout);
      assert.match(funded.stdout, /1\.234567 USDC/);
      assert.match(funded.stdout, /Network: Solana mainnet/);
      assert.match(funded.stdout, /Next steps/);
      assert.match(funded.stdout, /gyblos buyer login/);
      assert.match(funded.stdout, /gyblos buyer keys create my-key --limit 5/);
      assert.match(funded.stdout, /GYBLOS_API_KEY/);
      assert.match(
        funded.stdout,
        /gyblos buyer agent codex --write --token-env GYBLOS_API_KEY/,
      );

      const fundedJson = await cliE2eRun(
        ['buyer', 'quickstart', '--json'],
        options,
      );
      assert.equal(fundedJson.code, 0, fundedJson.stderr || fundedJson.stdout);
      const fundedDocument = JSON.parse(fundedJson.stdout) as Envelope;
      assert.equal(fundedDocument.ok, true);
      assert.equal(fundedDocument.data?.balance?.usdcAtomic, '1234567');
      assert.equal(fundedDocument.data?.balance?.solLamports, '2000000000');

      for (const argv of [
        ['buyer', 'quickstart', '--dry-run'],
        ['buyer', 'quickstart', '--free-only'],
        ['buyer', 'quickstart', '--bogus'],
        ['buyer', 'quickstart', 'extra'],
      ]) {
        const refused = await cliE2eRun(argv, options);
        assert.equal(refused.code, 1, `expected refusal for ${argv}`);
      }
    } finally {
      await rpc.close();
      await workspace.close();
    }
  },
);

void test(
  'buyer quickstart does not ask for money while an answer is running',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async () => {
    const host = await cliE2eHost();
    const engine = engineThatStalls();
    try {
      const seller = await host.seller(
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.LOW,
        undefined,
        engine.completion,
      );
      const buyer = await host.buyer([seller], () => {}, {
        usdcAtomic: 1_000_000n,
      });
      await buyer.start();
      answered(await buyer.ask('open the channel'));
      engine.stall(true);
      const cut = new AbortController();
      const running = await stream(
        buyer,
        'question while the answer runs',
        cut.signal,
      );

      const quickstart = await buyer.run(['buyer', 'quickstart']);
      assert.equal(quickstart.code, 0, quickstart.stderr || quickstart.stdout);
      assert.ok(
        !quickstart.stdout.includes('Your wallet has no USDC'),
        `money in a channel in use must count in: ${quickstart.stdout}`,
      );
      assert.match(quickstart.stdout, /Open channels:/);
      assert.match(quickstart.stdout, /Next steps/);

      const json = await buyer.run(['buyer', 'quickstart', '--json']);
      assert.equal(json.code, 0, json.stderr || json.stdout);
      const document = JSON.parse(json.stdout) as Envelope;
      assert.equal(document.ok, true);
      assert.equal(
        document.data?.openChannelsAtomic,
        null,
        `an amount in doubt is null, not zero, in: ${json.stdout}`,
      );

      cut.abort();
      engine.stall(false);
      engine.finish();
      await running.rest().catch(() => {});
      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
void test(
  'buyer quickstart counts an open channel when the wallet itself is empty',
  { skip: NATIVE_CAPABILITY.transportSkip, timeout: CLI_E2E.hostMs },
  async () => {
    const host = await cliE2eHost();
    try {
      const seller = await host.seller();
      const buyer = await host.buyer([seller], () => {}, {
        usdcAtomic: 1_000_000n,
      });
      await buyer.start();
      const asked = await buyer.ask('synthetic question for the channel count');
      assert.equal(asked.execution, 'paid');
      const deposit = BigInt(asked.payment?.depositAtomic ?? '0');
      const spent = BigInt(asked.payment?.cumulativeAtomic ?? '0');
      assert.equal(deposit, 1_000_000n);
      const expected = atomicToUsdc(deposit - spent);

      const quickstart = await buyer.run(['buyer', 'quickstart']);
      assert.equal(quickstart.code, 0, quickstart.stderr || quickstart.stdout);
      assert.ok(
        quickstart.stdout.includes(`Open channels: ${expected} USDC`),
        `channel money must count in: ${quickstart.stdout}`,
      );
      assert.ok(
        !quickstart.stdout.includes('Your wallet has no USDC'),
        `channel money must count in: ${quickstart.stdout}`,
      );
      assert.match(quickstart.stdout, /Next steps/);

      const json = await buyer.run(['buyer', 'quickstart', '--json']);
      assert.equal(json.code, 0, json.stderr || json.stdout);
      const document = JSON.parse(json.stdout) as Envelope;
      assert.equal(document.ok, true);
      assert.equal(document.data?.openChannelsAtomic, String(deposit - spent));

      assert.equal(host.externalBlocked(), false);
    } finally {
      await host.close();
    }
  },
);
