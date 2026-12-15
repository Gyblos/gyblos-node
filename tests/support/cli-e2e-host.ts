import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { address } from '@solana/kit';

import { PAID_BUYER } from '@gyblos/buyer/constants';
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
import { IDENTITY_ACCEPTANCE } from '@gyblos/lab-harness/acceptance/identity-constants';
import { createAcceptanceRegistry } from '@gyblos/lab-harness/acceptance/identity-registry';
import {
  createAcceptanceWorkspace,
  type AcceptanceWorkspace,
} from '@gyblos/lab-harness/acceptance/workspace';
import { serializeBuyerConfigDocument } from '@gyblos/node/buyer-config-serialize';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { nodeKeySigner, parseRoleConfig } from '@gyblos/node/roles';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import { BUYER_API, type BuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { MODEL_IDS, P2P_ROLES } from '@gyblos/protocol/constants';

import { cliE2eAsk } from './cli-e2e-ask';
import { cliE2eChain } from './cli-e2e-chain';
import { cliE2eClock } from './cli-e2e-clock';
import { CLI_E2E, CLI_E2E_ENV } from './cli-e2e-constants';
import { cliE2ePorts } from './cli-e2e-port';
import {
  cliE2eEnvironment,
  cliE2eRun,
  cliE2eStart,
  type CliE2eProcess,
} from './cli-e2e-process';
import { cliE2eUntil as until } from './cli-e2e-wait';
import {
  contractCompletion,
  FAKE_OPENAI_MODEL,
  startFakeOpenAi,
} from './fake-openai';
import { httpMultiIndex } from './http-multiseller-index';

export const CLI_E2E_MODEL = MODEL_IDS.LLAMA_3_3_70B;

export const CLI_E2E_OFFERS = {
  PAID: 'paid',
  FREE: 'free',
} as const;
export type CliE2eOffer = (typeof CLI_E2E_OFFERS)[keyof typeof CLI_E2E_OFFERS];

export const CLI_E2E_PRICES = {
  LOW: { input: '1', output: '2' },
  HIGH: { input: '100', output: '200' },
} as const;
type CliE2ePrice = (typeof CLI_E2E_PRICES)[keyof typeof CLI_E2E_PRICES];
export const CLI_E2E_CONTEXT_TOKENS = 32768;

export function sellerConfig(
  indexUrl: string,
  engineUrl: string,
  offer: CliE2eOffer,
  price: CliE2ePrice,
) {
  return [
    'version = 1',
    '[node]',
    'network = "mainnet"',
    '[discovery]',
    'publish = true',
    `url = "${indexUrl}"`,
    '[[offers]]',
    `model = "${CLI_E2E_MODEL}"`,
    'reasoning = ["off"]',
    `engine = { kind = "openai", url = "${engineUrl}", upstream_model = "${FAKE_OPENAI_MODEL}", context_tokens = ${CLI_E2E_CONTEXT_TOKENS} }`,
    offer === CLI_E2E_OFFERS.FREE
      ? 'free = { daily_token_cap = 10000, per_buyer_cap = 1000 }'
      : `price = { input_per_mtok = "${price.input}", output_per_mtok = "${price.output}", currency = "USDC" }`,
    '',
  ].join('\n');
}

export async function cliE2eHost(extra: Readonly<Record<string, string>> = {}) {
  const signal = AbortSignal.timeout(CLI_E2E.hostMs);
  const workspaces: AcceptanceWorkspace[] = [];
  const processes: CliE2eProcess[] = [];
  const clockHome = await createAcceptanceWorkspace();
  workspaces.push(clockHome);
  const clock = await cliE2eClock(clockHome.root);
  const chain = await cliE2eChain(clock.now);
  const index = await httpMultiIndex(SOLANA_NETWORKS.MAINNET, clock.now);
  const registry = await createAcceptanceRegistry(
    signal,
    MAINNET_IDENTITY_REGISTRY,
  );
  const ports = cliE2ePorts();
  const buyerPort = await ports.reserve();
  const workspace = async () => {
    const created = await createAcceptanceWorkspace();
    workspaces.push(created);
    return created;
  };
  const track = (started: CliE2eProcess) => {
    processes.push(started);
    return started;
  };

  const engines: Awaited<ReturnType<typeof startFakeOpenAi>>[] = [];
  async function seller(
    offer: CliE2eOffer = CLI_E2E_OFFERS.PAID,
    price: CliE2ePrice = CLI_E2E_PRICES.LOW,
    feePayerLamports: bigint = CLI_E2E.sellerLamports,
  ) {
    const engine = await startFakeOpenAi(contractCompletion('ok'));
    engines.push(engine);
    const home = await workspace();
    const addresses = join(home.root, 'addresses.jsonl');
    const env = cliE2eEnvironment({
      ...home.environment,
      HOME: home.root,
      GYBLOS_RPC_URL: chain.url,
      GYBLOS_CONFIG: join(home.root, 'config.toml'),
      GYBLOS_RELAY_ONLY: '0',
      GYBLOS_IROH_BIND: `${LOCALHOST}:${await ports.reserve()}`,
      [CLI_E2E_ENV.addresses]: addresses,
      [CLI_E2E_ENV.clock]: clock.path,
      ...extra,
    });
    const setup = await cliE2eRun(
      ['setup', '--role', P2P_ROLES.SELLER, '--mint', MAINNET_USDC],
      { cwd: home.root, env },
    );
    assert.equal(setup.code, 0, setup.stderr);
    const role = parseRoleConfig(
      JSON.parse(
        await readFile(
          rolePathIn(home.environment, P2P_ROLES.SELLER, ROLE_FILES.roleConfig),
          'utf8',
        ),
      ),
    );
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
      sellerConfig(index.baseUrl, engine.base, offer, price),
      {
        mode: FILE_MODES.privateFile,
      },
    );
    const statusPath = rolePathIn(
      home.environment,
      P2P_ROLES.SELLER,
      ROLE_FILES.status,
    );
    let running: CliE2eProcess | undefined;
    const start = async () => {
      const started = track(
        cliE2eStart(['seller', 'start'], { cwd: home.root, env }),
      );
      running = started;
      await until(
        async () => {
          const status: unknown = JSON.parse(
            await readFile(statusPath, 'utf8'),
          );
          return typeof status === 'object' &&
            status !== null &&
            'status' in status &&
            status.status === 'ready'
            ? true
            : undefined;
        },
        () => started.finished()?.stderr,
        'seller start',
      );
      return started;
    };
    const launched = await start();
    const lines = (await readFile(addresses, 'utf8')).trim().split('\n');
    const directAddresses: unknown = JSON.parse(lines.at(-1)!);
    assert.ok(Array.isArray(directAddresses));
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
      generations: () =>
        engine.seen.filter((seen) => seen.url === '/v1/chat/completions')
          .length,
    };
  }
  type Seller = Awaited<ReturnType<typeof seller>>;

  async function buyer(
    sellers: readonly Seller[],
    adjust: (config: BuyerSelectionConfig) => void = () => {},
    options: { desktopChosenPrices?: boolean; usdcAtomic?: bigint } = {},
  ) {
    const home = await workspace();
    const env = cliE2eEnvironment({
      ...home.environment,
      HOME: home.root,
      GYBLOS_RPC_URL: chain.url,
      [CLI_E2E_ENV.buyerPort]: String(buyerPort),
      [CLI_E2E_ENV.terminal]: '1',
      [CLI_E2E_ENV.clock]: clock.path,
      [CLI_E2E_ENV.desktopChosenPrices]:
        options.desktopChosenPrices === true ? '1' : '0',
      ...extra,
    });
    const first = sellers[0]!;
    const answers = [
      first.role.nodeId,
      first.role.owner,
      CLI_E2E_MODEL,
      '',
      '-',
      '64',
      '0.5',
      '5',
      '10',
      index.baseUrl,
      '',
      registry.url,
      'y',
    ];
    const init = await cliE2eRun(
      ['buyer', 'init', '--advanced', '--network', 'mainnet'],
      {
        cwd: home.root,
        env,
        answers,
      },
    );
    assert.equal(init.code, 0, init.stderr);
    const role = parseRoleConfig(
      JSON.parse(
        await readFile(
          rolePathIn(home.environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig),
          'utf8',
        ),
      ),
    );
    assert.ok(role.role === P2P_ROLES.BUYER);
    assert.equal(role.mint, MAINNET_USDC);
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
    const start = async (args: readonly string[] = [], root?: string) => {
      const started = track(
        cliE2eStart(['buyer', 'start', ...args], {
          cwd: home.root,
          env,
          root,
          desktop: options.desktopChosenPrices !== undefined,
        }),
      );
      running = started;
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
      );
      return started;
    };
    const ask = async (content: string, choice?: BuyerSellerChoice) =>
      cliE2eAsk(
        url,
        `${PAID_BUYER.authScheme} ${await token()}`,
        CLI_E2E_MODEL,
        content,
        choice,
      );
    return {
      home,
      role,
      env,
      init,
      configText,
      configPath,
      start,
      ask,
      url,
      token,
      current: () => {
        assert.ok(running);
        return running;
      },
      pool: () => inspectBatchPool(batchPoolPathsIn(home.environment)),
      balance: () => chain.balance(role.buyer),
      run: (
        args: readonly string[],
        answers?: readonly string[],
        root?: string,
      ) => cliE2eRun(args, { cwd: home.root, env, answers, root }),
    };
  }

  const close = async () => {
    const failures: unknown[] = [];
    for (const started of processes.reverse())
      await started.stop().catch((error: unknown) => failures.push(error));
    for (const closing of [
      ...engines.map((engine) => engine.close),
      registry.close,
      index.close,
      chain.close,
      ports.release,
      ...workspaces.map((entry) => entry.close),
    ])
      await closing().catch((error: unknown) => failures.push(error));
    assert.equal(failures.length, 0, 'Every CLI E2E resource must close');
  };
  return {
    chain,
    index,
    registry,
    seller,
    buyer,
    close,
    advance: async (ms: number) => {
      await clock.advance(ms);
      chain.sync();
    },
    externalBlocked: () =>
      processes.some((started) =>
        started.stderr().includes(CLI_E2E.externalBlocked),
      ),
  };
}
export type CliE2eHost = Awaited<ReturnType<typeof cliE2eHost>>;
