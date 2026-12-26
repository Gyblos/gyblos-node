import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after } from 'node:test';

import { address } from '@solana/kit';

import { CHAT_ROUTES, PAID_BUYER } from '@gyblos/buyer/constants';
import {
  parseBuyerSelectionConfig,
  type BuyerSelectionConfig,
} from '@gyblos/buyer/selection-config';
import {
  FILE_MODES,
  LOCALHOST,
  MAINNET_USDC,
  ROLE_FILES,
  rolePathIn,
} from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { MAINNET_IDENTITY_REGISTRY } from '@gyblos/identity/registry';
import { acceptanceIssuer } from '@gyblos/lab-harness/acceptance/buyer-session';
import { IDENTITY_ACCEPTANCE } from '@gyblos/lab-harness/acceptance/identity-constants';
import { createAcceptanceRegistry } from '@gyblos/lab-harness/acceptance/identity-registry';
import { createAcceptanceWorkspace } from '@gyblos/lab-harness/acceptance/workspace';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { nodeKeySigner } from '@gyblos/node/roles';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { cliE2eQuestions } from './cli-e2e-ask';
import { cliE2ePacedChain } from './cli-e2e-chain-pace';
import { cliE2eClock } from './cli-e2e-clock';
import { CLI_E2E, CLI_E2E_ENV } from './cli-e2e-constants';
import { engineQuestions } from './cli-e2e-engine';
import { readChainLog } from './cli-e2e-latency';
import { cliE2ePorts } from './cli-e2e-port';
import {
  cliE2eEnvironment,
  cliE2eRun,
  cliE2eStart,
  cliE2eSucceeds,
  type CliE2eProcess,
} from './cli-e2e-process';
import { cliE2eRelay } from './cli-e2e-relay';
import {
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eBuyerInitAnswers,
  cliE2eRole,
  cliE2eSellerConfig,
  type CliE2eBuyerOptions,
  type CliE2eEngine,
  type CliE2eOffer,
  type CliE2ePrice,
  type CliE2eSellerOptions,
} from './cli-e2e-setup';
import { cliE2eRunReady, cliE2eUntil as until } from './cli-e2e-wait';
import {
  contractCompletion,
  startFakeOpenAi,
  type Completion,
} from './fake-openai';
import { httpMultiIndex } from './http-multiseller-index';

export {
  CLI_E2E_CONTEXT_TOKENS,
  CLI_E2E_MODEL,
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  type CliE2eOffer,
  type CliE2ePrice,
} from './cli-e2e-setup';

export async function cliE2eHost(
  extra: Readonly<Record<string, string>> = {},
  initialSellerRoot?: string,
  indexOptions?: Parameters<typeof httpMultiIndex>[2],
  hostMs: number = CLI_E2E.hostMs,
) {
  const issuer = acceptanceIssuer();
  const buyers: CliE2eProcess[] = [];
  const renewals: ((now: number) => Promise<void>)[] = [];
  const processes: CliE2eProcess[] = [];
  await using setup = new AsyncDisposableStack();
  const ports = cliE2ePorts();
  setup.defer(ports.release);
  const clockHome = await createAcceptanceWorkspace();
  setup.defer(clockHome.close);
  const clock = await cliE2eClock(clockHome.root);
  const relay = cliE2eRelay(join(clockHome.root, 'relay-peers.json'));
  const chain = await cliE2ePacedChain(clock.now);
  setup.defer(chain.close);
  const index = await httpMultiIndex(
    SOLANA_NETWORKS.MAINNET,
    clock.now,
    indexOptions,
  );
  setup.defer(index.close);
  const registry = await createAcceptanceRegistry(
    AbortSignal.timeout(hostMs),
    MAINNET_IDENTITY_REGISTRY,
  );
  setup.defer(registry.close);
  const fixtures = setup.move();
  const workspace = async () => {
    const created = await createAcceptanceWorkspace();
    fixtures.defer(created.close);
    return created;
  };
  const track = (started: CliE2eProcess) => {
    processes.push(started);
    return started;
  };

  const engines: CliE2eEngine[] = [];
  async function seller(
    offer: CliE2eOffer = CLI_E2E_OFFERS.PAID,
    price: CliE2ePrice = CLI_E2E_PRICES.LOW,
    feePayerLamports: bigint = CLI_E2E.sellerLamports,
    completion: Completion = contractCompletion('ok'),
    options: CliE2eSellerOptions = {},
  ) {
    const engine = options.engine ?? (await startFakeOpenAi(completion));
    engines.push(engine);
    const home = await workspace();
    await options.prepare?.(home.environment);
    const addresses = join(home.root, 'addresses.jsonl');
    const env = cliE2eEnvironment({
      ...home.environment,
      HOME: home.root,
      GYBLOS_RPC_URL: chain.url,
      [CLI_E2E_ENV.readLog]: join(home.root, 'chain-reads.log'),
      GYBLOS_CONFIG: join(home.root, 'config.toml'),
      GYBLOS_RELAY_ONLY: '0',
      GYBLOS_IROH_BIND: `${LOCALHOST}:${await ports.reserve()}`,
      [CLI_E2E_ENV.issuer]: issuer.publicKey,
      [CLI_E2E_ENV.addresses]: addresses,
      [CLI_E2E_ENV.clock]: clock.path,
      ...extra,
    });
    await cliE2eSucceeds(
      ['setup', '--role', P2P_ROLES.SELLER, '--mint', MAINNET_USDC],
      { cwd: home.root, env },
    );
    const role = await cliE2eRole(home.environment, P2P_ROLES.SELLER);
    assert.ok(role.role === P2P_ROLES.SELLER && role.facilitator);
    assert.equal(role.rpcUrl, chain.url);
    await chain.fund(role.facilitator, feePayerLamports, 0n);
    index.allow(role.nodeId);
    await registry.bind(
      {
        nodeId: role.nodeId,
        owner: address(role.owner),
        nodeSigner: await nodeKeySigner(P2P_ROLES.SELLER, home.environment),
      },
      IDENTITY_ACCEPTANCE.initialSequence,
    );
    await writeFile(
      env.GYBLOS_CONFIG!,
      cliE2eSellerConfig(
        SOLANA_NETWORKS.MAINNET,
        index.baseUrl,
        engine.base,
        offer,
        price,
        options,
      ),
      { mode: FILE_MODES.privateFile },
    );
    if (options.beforeStart)
      await cliE2eSucceeds(options.beforeStart, { cwd: home.root, env });
    const statusPath = rolePathIn(
      home.environment,
      P2P_ROLES.SELLER,
      ROLE_FILES.status,
    );
    let running: CliE2eProcess | undefined;
    let starts = 0;
    const start = async () => {
      const runId = String(++starts);
      const started = track(
        cliE2eStart(['seller', 'start'], {
          cwd: home.root,
          env: { ...env, GYBLOS_P2P_RUN_ID: runId },
          root: starts === 1 ? initialSellerRoot : undefined,
        }),
      );
      running = started;
      await until(
        cliE2eRunReady(statusPath, runId),
        () => started.finished()?.stderr,
        'seller start',
      );
      return started;
    };
    const launched = await start();
    const lines = (await readFile(addresses, 'utf8')).trim().split('\n');
    const directAddresses: unknown = JSON.parse(lines.at(-1)!);
    assert.ok(Array.isArray(directAddresses));
    await relay.add(role.nodeId, directAddresses.map(String));
    return {
      home,
      role,
      env,
      first: launched,
      current: () => {
        assert.ok(running);
        return running;
      },
      directAddresses: directAddresses.map(String),
      start,
      engine,
      run: (args: readonly string[]) =>
        cliE2eRun(args, { cwd: home.root, env }),
      status: async (): Promise<unknown> =>
        JSON.parse(await readFile(statusPath, 'utf8')),
      generations: () => engineQuestions(engine.seen),
      chainLog: () => readChainLog(env[CLI_E2E_ENV.readLog]!),
    };
  }
  type Seller = Awaited<ReturnType<typeof seller>>;

  async function buyer(
    sellers: readonly Pick<Seller, 'role' | 'directAddresses'>[],
    adjust: (config: BuyerSelectionConfig) => void = () => {},
    options: CliE2eBuyerOptions = {},
  ) {
    const home = await workspace();
    const buyerPort = await ports.reserve();
    const env = cliE2eEnvironment({
      ...home.environment,
      HOME: home.root,
      GYBLOS_RPC_URL: chain.url,
      [CLI_E2E_ENV.issuer]: issuer.publicKey,
      [CLI_E2E_ENV.buyerPort]: String(buyerPort),
      [CLI_E2E_ENV.relayPeers]: relay.path,
      [CLI_E2E_ENV.terminal]: '1',
      [CLI_E2E_ENV.clock]: clock.path,
      [CLI_E2E_ENV.readLog]: join(home.root, 'chain-reads.log'),
      [CLI_E2E_ENV.desktopChosenPrices]:
        options.desktopChosenPrices === true ? '1' : '0',
      ...extra,
    });
    const first = sellers[0]!;
    const answers =
      options.answers ??
      cliE2eBuyerInitAnswers(first.role, index.baseUrl, registry.url);
    const init = await cliE2eRun(
      ['buyer', 'init', '--advanced', '--network', 'mainnet'],
      {
        cwd: home.root,
        env,
        answers,
      },
    );
    assert.equal(init.code, 0, init.stderr);
    const role = await cliE2eRole(home.environment, P2P_ROLES.BUYER);
    assert.ok(role.role === P2P_ROLES.BUYER);
    assert.equal(role.mint, MAINNET_USDC);
    await issuer.login(home.environment, clock.now());
    const tokens = options.usdcAtomic ?? CLI_E2E.buyerTokens;
    await chain.fund(role.buyer, CLI_E2E.buyerLamports, tokens);
    const configPath = rolePathIn(
      home.environment,
      P2P_ROLES.BUYER,
      ROLE_FILES.buyerConfig,
    );
    const configText = await readFile(configPath, 'utf8');
    const config = parseBuyerSelectionConfig(parseBuyerConfigToml(configText));
    config.sellers = sellers.map((entry) => ({
      owner: entry.role.owner,
      nodeId: entry.role.nodeId,
      directAddresses: entry.directAddresses,
      relayUrl: null,
      manualTrust: false,
    }));
    adjust(config);
    await writeFile(configPath, serializeBuyerConfigDocument(config), {
      mode: FILE_MODES.privateFile,
    });
    let running: CliE2eProcess | undefined;
    const url = `http://${LOCALHOST}:${buyerPort}`;
    const token = async () =>
      (
        await readFile(
          rolePathIn(home.environment, P2P_ROLES.BUYER, PAID_BUYER.tokenFile),
          'utf8',
        )
      ).trim();
    const accepts = async (
      path: typeof CHAT_ROUTES.models | typeof BUYER_API.STATUS_PATH,
    ) => {
      const response = await fetch(url + path, {
        headers: {
          authorization: `${PAID_BUYER.authScheme} ${await token()}`,
        },
      });
      await response.body?.cancel();
      return response.ok;
    };
    renewals.push(async (now) => {
      await issuer.login(home.environment, now);
      if (running && !running.finished() && !running.child.killed)
        assert.ok(await accepts(CHAT_ROUTES.models));
    });
    const start = async (args: readonly string[] = [], root?: string) => {
      const started = track(
        cliE2eStart(['buyer', 'start', ...args], {
          cwd: home.root,
          env,
          root,
          desktop: options.desktopChosenPrices !== undefined,
        }),
      );
      buyers.push(started);
      running = started;
      await until(
        async () => (await accepts(BUYER_API.STATUS_PATH)) || undefined,
        () => started.finished()?.stderr,
        'buyer start',
      );
      return started;
    };
    const pool = () => inspectBatchPool(batchPoolPathsIn(home.environment));
    return {
      home,
      role,
      env,
      init,
      configText,
      configPath,
      start,
      ...cliE2eQuestions({ url, token, pool }),
      url,
      token,
      current: () => {
        assert.ok(running);
        return running;
      },
      pool,
      balance: () => chain.balance(role.buyer),
      run: (
        args: readonly string[],
        answers?: readonly string[],
        root?: string,
      ) => cliE2eRun(args, { cwd: home.root, env, answers, root }),
      chainLog: () => readChainLog(env[CLI_E2E_ENV.readLog]!),
    };
  }

  const dispose = async () => {
    const failures: unknown[] = [];
    const failed = (error: unknown) => failures.push(error);
    for (const started of processes.reverse())
      await started.stop().catch(failed);
    for (const engine of engines) await engine.close().catch(failed);
    await fixtures.disposeAsync().catch(failed);
    assert.equal(failures.length, 0, 'Every CLI E2E resource must close');
  };
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= dispose());
  if (process.env.NODE_TEST_CONTEXT) after(close);
  return {
    chain,
    index,
    issuer,
    ports,
    registry,
    relay,
    child: {
      [CLI_E2E_ENV.issuer]: issuer.publicKey,
      [CLI_E2E_ENV.clock]: clock.path,
    },
    seller,
    buyer,
    close,
    now: clock.now,
    renewLogins: async () => {
      for (const renew of renewals) await renew(clock.now());
    },
    advance: async (ms: number) => {
      await clock.advance(
        ms,
        renewals,
        buyers.some((buyer) => !buyer.finished() && !buyer.child.killed),
      );
      chain.sync();
    },
    externalBlocked: () =>
      processes.some((started) =>
        started.stderr().includes(CLI_E2E.externalBlocked),
      ),
  };
}
export type CliE2eHost = Awaited<ReturnType<typeof cliE2eHost>>;
