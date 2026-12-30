import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MODEL_IDS } from '@gyblos/protocol/constants';

import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
  type CliE2eOffer,
  type CliE2ePrice,
} from './cli-e2e-host';
import { cliE2eSellerSummary } from './cli-e2e-seller-channel';
import { cliE2eSlow } from './cli-e2e-slow';
import {
  buildJourneyApp,
  launchJourneyApp,
  type JourneyApp,
  type JourneyBuild,
} from './desktop-journey-app';
import { journeyAuth } from './desktop-journey-auth';
import { JOURNEY_TIMES } from './desktop-journey-constants';
import { contractCompletion, type Completion } from './fake-openai';

export const JOURNEY_MODELS = {
  FIRST: MODEL_IDS.LLAMA_3_3_70B,
  SECOND: MODEL_IDS.GEMMA_4_26B,
  WAITED: MODEL_IDS.DEEPSEEK_V4_1_FLASH_1214,
  INTERRUPTED: MODEL_IDS.KIMI_K3,
} as const;
const FREE_MODEL = MODEL_IDS.INKLING_2_MINI;
const FEE_PAYER_LAMPORTS = 100_000_000n;
const FUNDS = { lamports: 50_000_000n, usdc: 10_000_000n } as const;

export interface JourneyNetworkOptions {
  environment?: Record<string, string>;
  localSeller?: Parameters<CliE2eHost['seller']>[4];
  models?: readonly string[];
  usdc?: bigint;
  prices?: ReadonlyMap<string, CliE2ePrice>;
  alsoFree?: readonly string[];
}

const freeKey = (model: string) => `${model} free`;

const TOKENS = { input: 3n, output: 2n } as const;
const PERCENT = 100n;
const WITH_FEE = 104n;

function answerCost({ input, output }: CliE2ePrice) {
  const tokens = TOKENS.input * BigInt(input) + TOKENS.output * BigInt(output);
  return (tokens * WITH_FEE + PERCENT - 1n) / PERCENT;
}

async function journeySellers(
  host: CliE2eHost,
  models: readonly string[],
  price: (model: string) => CliE2ePrice,
  alsoFree: readonly string[],
  localSeller?: JourneyNetworkOptions['localSeller'],
) {
  const completions = new Map<string, Completion>();
  const seller = (model: string, offer: CliE2eOffer) =>
    host.seller(
      offer,
      price(model),
      FEE_PAYER_LAMPORTS,
      (response) =>
        (completions.get(model) ?? contractCompletion('ok'))(response),
      { model, ...(offer === CLI_E2E_OFFERS.PAID && localSeller) },
    );
  const sellers = new Map<string, Awaited<ReturnType<typeof seller>>>();
  for (const model of models)
    sellers.set(model, await seller(model, CLI_E2E_OFFERS.PAID));
  for (const model of alsoFree)
    sellers.set(freeKey(model), await seller(model, CLI_E2E_OFFERS.FREE));
  sellers.set(FREE_MODEL, await seller(FREE_MODEL, CLI_E2E_OFFERS.FREE));
  return { completions, sellers };
}

export async function journeyNetwork(
  directory: string,
  options: JourneyNetworkOptions = {},
) {
  const build = await buildJourneyApp(directory);
  const host = await cliE2eHost(
    options.environment,
    undefined,
    undefined,
    JOURNEY_TIMES.hostMs,
  );
  try {
    return await journeyWorld({ directory, host, build }, options);
  } catch (error) {
    await host.close();
    throw error;
  }
}

async function journeyWorld(
  {
    directory,
    host,
    build,
  }: { directory: string; host: CliE2eHost; build: JourneyBuild },
  {
    models = Object.values(JOURNEY_MODELS),
    usdc = FUNDS.usdc,
    prices,
    alsoFree = [],
    localSeller,
  }: JourneyNetworkOptions,
) {
  const price = (model: string) => prices?.get(model) ?? CLI_E2E_PRICES.LOW;
  const { completions, sellers } = await journeySellers(
    host,
    models,
    price,
    alsoFree,
    localSeller,
  );
  const auth = await journeyAuth(host.issuer);
  const peers = join(directory, 'peers.json');
  await writeFile(
    peers,
    JSON.stringify(
      Object.fromEntries(
        [...sellers.values()].map(({ role, directAddresses }) => [
          role.nodeId,
          directAddresses,
        ]),
      ),
    ),
  );
  const port = await host.ports.reserve();
  const slots = setInterval(
    () => host.chain.vm.nextSlot(),
    JOURNEY_TIMES.slotMs,
  );
  let app: JourneyApp | undefined;
  const opened: JourneyApp[] = [];
  let closing: Promise<void> | undefined;
  let funded = 0n;
  let charged = 0n;
  let session = 0n;
  return {
    host,
    async open(computer: string) {
      const root = join(directory, computer);
      session = 0n;
      await mkdir(root, { recursive: true, mode: 0o700 });
      app = await launchJourneyApp({
        build,
        root,
        routes: {
          auth: auth.url,
          chain: host.chain.url,
          index: host.index.baseUrl,
          registry: host.registry.url,
        },
        issuer: host.issuer.publicKey,
        port,
        peers,
      });
      opened.push(app);
      return app;
    },
    blocked: async () =>
      (await Promise.all(opened.map((entry) => entry.blocked()))).join(''),
    async fund(address: string) {
      await host.chain.fund(address, FUNDS.lamports, usdc);
      funded += usdc;
      cliE2eSlow(host);
    },
    async topUp(address: string, amount: bigint) {
      await host.chain.fund(address, 0n, amount);
      funded += amount;
    },
    cost: (model: string) => answerCost(price(model)),
    answerWith: (model: string, completion: Completion) =>
      completions.set(model, completion),
    generations: (model: string) => sellers.get(model)?.generations() ?? 0,
    async stopFree(model: string) {
      const seller = sellers.get(freeKey(model));
      if (!seller) throw new Error(`No free seller serves ${model}.`);
      await seller.current().stop();
    },
    async sellerWindow(model: string) {
      const seller = sellers.get(model);
      if (!seller) throw new Error('No seller');
      return (await cliE2eSellerSummary(seller.home.environment)).blockWindow;
    },
    async sellerCharged(model: string) {
      const seller = sellers.get(model);
      if (!seller) throw new Error(`No seller serves ${model}.`);
      const journal = await cliE2eSellerSummary(seller.home.environment);
      return BigInt(journal.snapshot.cumulativeAtomic);
    },
    charge(amount: bigint) {
      charged += amount;
      session += amount;
    },
    spent: () => session,
    async truth(address: string) {
      const available = await host.chain.balance(address);
      const total = funded - charged;
      return { total, available, held: total - available };
    },
    close: () =>
      (closing ??= (async () => {
        clearInterval(slots);
        if (app?.running()) await app.kill();
        await auth.close();
        await host.close();
      })()),
  };
}
export type JourneyNetwork = Awaited<ReturnType<typeof journeyNetwork>>;
