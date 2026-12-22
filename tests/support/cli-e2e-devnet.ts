import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

import { address } from '@solana/kit';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { parseBuyerSelectionConfig } from '@gyblos/buyer/selection-config';
import { FILE_MODES, LOCALHOST, ROLE_FILES, rolePathIn } from '@gyblos/config';
import { SOLANA_CHAINS } from '@gyblos/config/chain';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { DEVNET_IDENTITY_REGISTRY } from '@gyblos/identity/registry';
import { acceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { IDENTITY_ACCEPTANCE } from '@gyblos/lab-harness/acceptance/identity-constants';
import { createAcceptanceRegistry } from '@gyblos/lab-harness/acceptance/identity-registry';
import {
  createAcceptanceWorkspace,
  type AcceptanceWorkspace,
} from '@gyblos/lab-harness/acceptance/workspace';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { nodeKeySigner } from '@gyblos/node/roles';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { isMain } from '@gyblos/runtime';

import { CLI_E2E, CLI_E2E_ENV } from './cli-e2e-constants';
import {
  DEVNET_E2E,
  devnetProxy,
  redact,
  redactText,
} from './cli-e2e-devnet-chain';
import { devnetFundingNeeds } from './cli-e2e-devnet-funder';
import {
  poolSummary,
  readRole,
  roleDiagnostics,
  waitFunded,
} from './cli-e2e-devnet-homes';
import { cliE2ePorts } from './cli-e2e-port';
import {
  cliE2eEnvironment,
  cliE2eRun,
  cliE2eStart,
  type CliE2eProcess,
} from './cli-e2e-process';
import { cliE2eReply } from './cli-e2e-reply';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eBuyerInitAnswers,
  cliE2eSellerConfig,
} from './cli-e2e-setup';
import { cliE2eUntil as until } from './cli-e2e-wait';
import { contractCompletion, startFakeOpenAi } from './fake-openai';
import { httpMultiIndex } from './http-multiseller-index';

const DEVNET = SOLANA_CHAINS[SOLANA_NETWORKS.DEVNET];

export async function devnetCliE2e(rpcUrl: string = DEVNET.rpcUrl) {
  const signal = AbortSignal.timeout(
    DEVNET_E2E.fundingMs + DEVNET_E2E.withdrawMs + CLI_E2E.hostMs,
  );
  const workspaces: AcceptanceWorkspace[] = [];
  const processes: CliE2eProcess[] = [];
  const chain = await devnetProxy(rpcUrl);
  const index = await httpMultiIndex(SOLANA_NETWORKS.DEVNET);
  const registry = await createAcceptanceRegistry(
    signal,
    DEVNET_IDENTITY_REGISTRY,
  );
  const engine = await startFakeOpenAi(contractCompletion('ok'));
  const issuer = acceptanceIssuer();
  const ports = cliE2ePorts();
  const buyerPort = await ports.reserve();
  const report: Record<string, unknown> = { rpc: 'devnet' };
  const steps: Record<string, unknown> = {};
  report.steps = steps;
  const track = (started: CliE2eProcess) => {
    processes.push(started);
    return started;
  };
  const workspace = async () => {
    const created = await createAcceptanceWorkspace();
    workspaces.push(created);
    return created;
  };
  let sellerEnv: NodeJS.ProcessEnv | undefined;
  let buyerEnv: NodeJS.ProcessEnv | undefined;
  let sellerHome = '';
  let buyerHome = '';
  try {
    const sellerSpace = await workspace();
    sellerHome = sellerSpace.root;
    sellerEnv = cliE2eEnvironment({
      ...sellerSpace.environment,
      HOME: sellerSpace.root,
      GYBLOS_RPC_URL: chain.url,
      [CLI_E2E_ENV.issuer]: issuer.publicKey,
      GYBLOS_CONFIG: `${sellerSpace.root}/config.toml`,
      GYBLOS_RELAY_ONLY: '0',
      GYBLOS_IROH_BIND: `${LOCALHOST}:${await ports.reserve()}`,
      [CLI_E2E_ENV.addresses]: `${sellerSpace.root}/addresses.jsonl`,
    });
    const setup = await cliE2eRun(
      ['setup', '--role', P2P_ROLES.SELLER, '--mint', DEVNET.usdc],
      { cwd: sellerSpace.root, env: sellerEnv, timeoutMs: DEVNET_E2E.stepMs },
    );
    assert.equal(setup.code, 0, setup.stderr);
    const seller = await readRole(sellerSpace.environment, P2P_ROLES.SELLER);
    assert.ok(seller.role === P2P_ROLES.SELLER && seller.facilitator);
    index.allow(seller.nodeId);
    await registry.bind(
      {
        nodeId: seller.nodeId,
        owner: address(seller.owner),
        nodeSigner: await nodeKeySigner(
          P2P_ROLES.SELLER,
          sellerSpace.environment,
        ),
      },
      IDENTITY_ACCEPTANCE.initialSequence,
    );
    await writeFile(
      sellerEnv.GYBLOS_CONFIG!,
      cliE2eSellerConfig(
        SOLANA_NETWORKS.DEVNET,
        index.baseUrl,
        engine.base,
        CLI_E2E_OFFERS.PAID,
        CLI_E2E_PRICES.HIGH,
      ),
      { mode: FILE_MODES.privateFile },
    );

    const buyerSpace = await workspace();
    buyerHome = buyerSpace.root;
    buyerEnv = cliE2eEnvironment({
      ...buyerSpace.environment,
      HOME: buyerSpace.root,
      GYBLOS_RPC_URL: chain.url,
      [CLI_E2E_ENV.issuer]: issuer.publicKey,
      [CLI_E2E_ENV.buyerPort]: String(buyerPort),
      [CLI_E2E_ENV.terminal]: '1',
      [CLI_E2E_ENV.expiredCheckMs]: DEVNET_E2E.expiredCheckMs,
    });
    const init = await cliE2eRun(
      ['buyer', 'init', '--advanced', '--network', SOLANA_NETWORKS.DEVNET],
      {
        cwd: buyerSpace.root,
        env: buyerEnv,
        answers: cliE2eBuyerInitAnswers(seller, index.baseUrl, registry.url),
        timeoutMs: DEVNET_E2E.stepMs,
      },
    );
    assert.equal(init.code, 0, init.stderr);
    const buyer = await readRole(buyerSpace.environment, P2P_ROLES.BUYER);
    assert.ok(buyer.role === P2P_ROLES.BUYER);
    assert.equal(buyer.mint, DEVNET.usdc);
    await issuer.login(buyerSpace.environment, Date.now());

    await waitFunded(
      chain,
      rpcUrl,
      devnetFundingNeeds(seller.facilitator, buyer.buyer),
    );

    const sellerStatus = rolePathIn(
      sellerSpace.environment,
      P2P_ROLES.SELLER,
      ROLE_FILES.status,
    );
    const sellerProcess = track(
      cliE2eStart(['seller', 'start'], {
        cwd: sellerSpace.root,
        env: sellerEnv,
      }),
    );
    await until(
      async () => {
        const status: unknown = JSON.parse(
          await readFile(sellerStatus, 'utf8'),
        );
        return typeof status === 'object' &&
          status !== null &&
          'status' in status &&
          status.status === 'ready'
          ? true
          : undefined;
      },
      () => sellerProcess.finished()?.stderr,
      'seller start',
      DEVNET_E2E.stepMs,
    );
    const lines = (await readFile(sellerEnv[CLI_E2E_ENV.addresses]!, 'utf8'))
      .trim()
      .split('\n');
    const directAddresses: unknown = JSON.parse(lines.at(-1)!);
    assert.ok(Array.isArray(directAddresses));

    const configPath = rolePathIn(
      buyerSpace.environment,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerConfig,
    );
    const config = parseBuyerSelectionConfig(
      parseBuyerConfigToml(await readFile(configPath, 'utf8')),
    );
    config.sellers = [
      {
        owner: seller.owner,
        nodeId: seller.nodeId,
        directAddresses: directAddresses.map(String),
        relayUrl: null,
        manualTrust: false,
      },
    ];
    config.request.maxAtomic = DEVNET_E2E.maxAtomic;
    config.request.priceCeilings = { ...DEVNET_E2E.priceCeilings };
    assert.ok(config.session);
    config.session = {
      ...config.session,
      depositAtomic: String(DEVNET_E2E.deposit),
      renewalBudgetAtomic: DEVNET_E2E.renewalBudget,
    };
    await writeFile(configPath, serializeBuyerConfigDocument(config), {
      mode: FILE_MODES.privateFile,
    });

    const url = `http://${LOCALHOST}:${buyerPort}`;
    const token = async () =>
      (
        await readFile(
          rolePathIn(
            buyerSpace.environment,
            P2P_ROLES.BUYER,
            PAID_BUYER.tokenFile,
          ),
          'utf8',
        )
      ).trim();
    let buyerProcess: CliE2eProcess | undefined;
    const startBuyer = async () => {
      const started = track(
        cliE2eStart(['buyer', 'start'], {
          cwd: buyerSpace.root,
          env: buyerEnv!,
        }),
      );
      buyerProcess = started;
      await until(
        async () => {
          const response = await fetch(url + BUYER_API.STATUS_PATH, {
            headers: {
              authorization: `${PAID_BUYER.authScheme} ${await token()}`,
            },
          });
          await response.body?.cancel();
          return response.ok ? true : undefined;
        },
        () => started.finished()?.stderr,
        'buyer start',
        DEVNET_E2E.stepMs,
      );
    };
    const ask = async (content: string) => {
      const response = await fetch(url + '/v1/chat/completions', {
        method: 'POST',
        signal: AbortSignal.timeout(DEVNET_E2E.stepMs),
        headers: {
          authorization: `${PAID_BUYER.authScheme} ${await token()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: CLI_E2E_MODEL,
          messages: [{ role: 'user', content }],
          max_tokens: 16,
          stream: false,
        }),
      });
      return cliE2eReply({
        status: response.status,
        text: await response.text(),
      });
    };
    const pool = () =>
      inspectBatchPool(batchPoolPathsIn(buyerSpace.environment));
    const balance = () => chain.tokens(buyer.buyer, DEVNET.usdc);
    const run = (args: readonly string[]) =>
      cliE2eRun(args, {
        cwd: buyerSpace.root,
        env: buyerEnv!,
        timeoutMs: DEVNET_E2E.stepMs,
      });
    const channel = async () => poolSummary(await pool());
    const funded = await balance();

    chain.mark('open-and-charge');
    await startBuyer();
    const charges = [];
    for (let at = 0; at < 2; at++) {
      const reply = await ask('synthetic devnet question');
      assert.equal(reply.execution, 'paid', JSON.stringify(reply));
      charges.push(reply.payment?.cumulativeAtomic);
    }
    assert.deepEqual(charges, [
      String(DEVNET_E2E.charge),
      String(2n * DEVNET_E2E.charge),
    ]);
    const opened = await channel();
    steps['open-and-charge'] = { cumulative: charges, pool: opened };

    chain.mark('renewal');
    const renewed = await ask('synthetic devnet question after exhaustion');
    assert.equal(renewed.execution, 'paid', JSON.stringify(renewed));
    const replaced = await channel();
    assert.ok(replaced[0]?.channel);
    assert.notEqual(replaced[0]?.channel, opened[0]?.channel);
    assert.equal(renewed.payment?.cumulativeAtomic, String(DEVNET_E2E.charge));
    steps.renewal = {
      cumulative: renewed.payment?.cumulativeAtomic,
      continuation: Boolean(renewed.payment?.continuation),
      pool: replaced,
    };

    chain.mark('close');
    assert.equal((await buyerProcess!.stop()).code, 0);
    const prefix = seller.nodeId.slice(0, DEVNET_E2E.prefixChars);
    const closed = await run(['buyer', 'channels', 'close', prefix]);
    assert.equal(closed.code, 0, closed.stdout + closed.stderr);
    steps.close = { exit: closed.code, pool: await channel() };

    chain.mark('withdraw');
    await startBuyer();
    const reopened = await ask('synthetic devnet question that reopens');
    assert.equal(reopened.execution, 'paid', JSON.stringify(reopened));
    assert.equal((await buyerProcess!.stop()).code, 0);
    assert.equal((await sellerProcess.stop()).code, 0);
    const deadline = Date.now() + DEVNET_E2E.withdrawMs;
    const attempts: number[] = [];
    for (;;) {
      const withdraw = await run(['buyer', 'withdraw', '--yes']);
      attempts.push(withdraw.code ?? -1);
      if (withdraw.code === 0) break;
      assert.equal(withdraw.code, 2, withdraw.stdout + withdraw.stderr);
      assert.ok(Date.now() < deadline, 'withdraw did not finish');
      await delay(DEVNET_E2E.withdrawPollMs);
    }
    steps.withdraw = {
      attempts: attempts.length,
      exits: [...new Set(attempts)],
      pool: await channel(),
    };
    report.buyerUsdcSpent = String(funded - (await balance()));
    report.ok = true;
  } catch (error) {
    report.ok = false;
    report.failure =
      error instanceof Error ? redactText(error.message) : 'failed';
    for (const [role, env, home] of [
      [P2P_ROLES.SELLER, sellerEnv, sellerHome],
      [P2P_ROLES.BUYER, buyerEnv, buyerHome],
    ] as const)
      if (env)
        report[`${role}Diagnostics`] = await roleDiagnostics(role, env, home);
  } finally {
    const transactions = [];
    for (const entry of chain.sent())
      transactions.push({
        step: entry.step,
        ...(await chain.transaction(entry.signature).catch(() => ({
          signature: redact(entry.signature),
          found: false,
        }))),
      });
    report.transactions = transactions;
    report.rpcErrors = chain.errors();
    for (const started of processes.reverse())
      await started.stop().catch(() => undefined);
    for (const closing of [
      engine.close,
      registry.close,
      index.close,
      chain.close,
      ports.release,
      ...workspaces.map((entry) => entry.close),
    ])
      await closing().catch(() => undefined);
  }
  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (isMain(import.meta.url, process.argv[1])) {
  const report = await devnetCliE2e();
  if (report.ok !== true) process.exitCode = 1;
}
