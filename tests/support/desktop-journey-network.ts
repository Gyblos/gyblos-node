import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { LOCALHOST } from '@gyblos/config';
import { usdcToAtomic } from '@gyblos/node/node-config-price';
import { MODEL_IDS, P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_E2E_ENV } from './cli-e2e-constants';
import { engineQuestions } from './cli-e2e-engine';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eHost,
  type CliE2eOffer,
  type CliE2ePrice,
} from './cli-e2e-host';
import { cliE2eSellerSummary } from './cli-e2e-seller-channel';
import { CLI_E2E_SLOW, cliE2eSlow } from './cli-e2e-slow';
import { cliE2eUntil } from './cli-e2e-wait';
import { diagnosticCodes } from './concurrency-load/diagnostic-codes';
import {
  buildJourneyApp,
  launchJourneyApp,
  type JourneyApp,
  type JourneyBuild,
} from './desktop-journey-app';
import { journeyAuth } from './desktop-journey-auth';
import { JOURNEY_TIMES } from './desktop-journey-constants';
import { journalWriting, slowJournal } from './desktop-journey-disk';
import { JOURNEY_HELD_CHECK } from './desktop-journey-fetch';
import { journeyRpc } from './desktop-journey-rpc';
import { journeySplit } from './desktop-journey-split';
import {
  contractCompletion,
  startFakeOpenAi,
  type Completion,
} from './fake-openai';

export const JOURNEY_MODELS = {
  FIRST: MODEL_IDS.LLAMA_3_3_70B,
  SECOND: MODEL_IDS.GEMMA_4_26B,
  WAITED: MODEL_IDS.GLM_5_3_FLASH,
  INTERRUPTED: MODEL_IDS.KIMI_K3,
} as const;
const AUTO_PRICE = { input: '0.4', output: '1.5' } as const;
export const JOURNEY_FREE_MODEL = MODEL_IDS.INKLING_2_MINI;
const FREE_TOKENS = { daily: 1_000_000, buyer: 100_000 } as const;
const FEE_PAYER_LAMPORTS = 100_000_000n;
const FUNDS = { lamports: 50_000_000n, usdc: 10_000_000n } as const;

export interface JourneyNetworkOptions {
  environment?: Record<string, string>;
  localSeller?: Parameters<CliE2eHost['seller']>[4];
  models?: readonly string[];
  usdc?: bigint;
  prices?: ReadonlyMap<string, CliE2ePrice>;
  alsoFree?: readonly string[];
  expires?: boolean;
  auto?: boolean;
}

const freeKey = (model: string) => `${model} free`;

const HOME = 'appData/gyblos-desktop/mainnet';
const TOKENS = { input: 3n, output: 2n } as const;
const PERCENT = 100n;
const MILLION = 1_000_000n;
const WITH_FEE = 104n;

function answerCost({ input, output }: CliE2ePrice) {
  const atomic =
    TOKENS.input * usdcToAtomic(input) + TOKENS.output * usdcToAtomic(output);
  const scale = PERCENT * MILLION;
  return (atomic * WITH_FEE + scale - 1n) / scale;
}

async function journeySellers(
  host: CliE2eHost,
  models: readonly string[],
  price: (model: string) => CliE2ePrice,
  alsoFree: readonly string[],
  localSeller?: JourneyNetworkOptions['localSeller'],
) {
  const completions = new Map<string, Completion>();
  const arrivals: { model: string; at: number }[] = [];
  const seller = async (model: string, offer: CliE2eOffer) => {
    if (offer === CLI_E2E_OFFERS.PAID && localSeller)
      return host.seller(offer, price(model), FEE_PAYER_LAMPORTS, undefined, {
        model,
        ...localSeller,
      });
    let questions = 0;
    const engine = await startFakeOpenAi((response) => {
      const asked = engineQuestions(engine.seen);
      const isQuestion = asked > questions;
      questions = asked;
      if (isQuestion) arrivals.push({ model, at: Date.now() });
      const chosen = isQuestion ? completions.get(model) : undefined;
      (chosen ?? contractCompletion('ok'))(response);
    });
    return host.seller(offer, price(model), FEE_PAYER_LAMPORTS, undefined, {
      model,
      engine,
      freeTokens: FREE_TOKENS,
    });
  };
  const sellers = new Map<string, Awaited<ReturnType<typeof seller>>>();
  for (const model of models)
    sellers.set(model, await seller(model, CLI_E2E_OFFERS.PAID));
  for (const model of alsoFree)
    sellers.set(freeKey(model), await seller(model, CLI_E2E_OFFERS.FREE));
  sellers.set(
    JOURNEY_FREE_MODEL,
    await seller(JOURNEY_FREE_MODEL, CLI_E2E_OFFERS.FREE),
  );
  return { arrivals, completions, sellers };
}

export async function journeyNetwork(
  directory: string,
  options: JourneyNetworkOptions = {},
) {
  const build = await buildJourneyApp();
  const host = await cliE2eHost(
    {
      ...options.environment,
      ...(options.expires && { [CLI_E2E_ENV.expiredCheckMs]: '1000' }),
    },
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
    auto = false,
  }: JourneyNetworkOptions,
) {
  const price = (model: string) =>
    prices?.get(model) ?? (auto ? AUTO_PRICE : CLI_E2E_PRICES.LOW);
  const { arrivals, completions, sellers } = await journeySellers(
    host,
    models,
    price,
    alsoFree,
    localSeller,
  );
  const auth = await journeyAuth(host.issuer, host.now);
  const rpc = await journeyRpc(host.chain.url);
  host.chain.searchable();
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
  let activeComputer: string | undefined;
  const opened: JourneyApp[] = [];
  let closing: Promise<void> | undefined;
  let funded = 0n;
  let charged = 0n;
  let uncollected = 0n;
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
          chain: rpc.url,
          index: host.index.baseUrl,
          registry: host.registry.url,
        },
        issuer: host.issuer.publicKey,
        port,
        peers,
        clock: host.child[CLI_E2E_ENV.clock],
      });
      opened.push(app);
      activeComputer = computer;
      return app;
    },
    holdCheck: (computer: string) =>
      writeFile(join(directory, computer, JOURNEY_HELD_CHECK), ''),
    releaseCheck: (computer: string) =>
      rm(join(directory, computer, JOURNEY_HELD_CHECK), { force: true }),
    slowJournal: (computer: string, ms: number) =>
      slowJournal(join(directory, computer), ms),
    journalWriting: (computer: string) =>
      journalWriting(join(directory, computer)),
    api: `http://${LOCALHOST}:${port}`,
    rpc,
    arrived: (model: string, since: number) =>
      arrivals.find((entry) => entry.model === model && entry.at >= since)?.at,
    receivers: (since: number) =>
      arrivals.filter(({ at }) => at >= since).map(({ model }) => model),
    listed: async (model: string) =>
      (
        await host.index.storage.list({
          model,
          now: host.now(),
          limit: 1,
          after: null,
        })
      ).length > 0,
    async later(ms: number) {
      if (app?.running()) throw new Error('Close the app before the clock.');
      await host.advance(ms);
      for (const model of models)
        await cliE2eUntil(
          async () => (await this.listed(model)) || undefined,
          () => undefined,
          `${model} is listed again`,
        );
    },
    async stopSeller(model: string) {
      await sellers.get(model)?.current().stop();
    },
    async otherBuyer(model: string) {
      const seller = sellers.get(model);
      if (!seller) throw new Error(`No seller serves ${model}.`);
      const buyer = await host.buyer([seller]);
      await buyer.start();
      return buyer;
    },
    home: (computer: string) => ({
      GYBLOS_HOME: join(directory, computer, HOME),
    }),
    async failureCounts(model: string) {
      const seller = sellers.get(model);
      const homes = [];
      if (activeComputer)
        homes.push({
          environment: this.home(activeComputer),
          role: P2P_ROLES.BUYER,
        });
      if (seller)
        homes.push({
          environment: seller.home.environment,
          role: P2P_ROLES.SELLER,
        });
      return diagnosticCodes(homes);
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
    split: (from: number, to: number) =>
      journeySplit({ from, to }, host.chain.landings(), host.chain.log()),
    trace: () => ({ calls: host.chain.log(), landings: host.chain.landings() }),
    quietSince() {
      if (host.chain.traveling()) return Infinity;
      const landed = host.chain.landings().at(-1)?.landedAt ?? 0;
      return landed + CLI_E2E_SLOW.finalMs;
    },
    uncollected(amount: bigint) {
      uncollected += amount;
    },
    async truth(address: string) {
      const available = await host.chain.balance(address);
      const total = funded - charged + uncollected;
      return { total, available, held: total - available };
    },
    close: () =>
      (closing ??= (async () => {
        clearInterval(slots);
        if (app?.running()) await app.kill();
        await auth.close();
        await rpc.close();
        await host.close();
      })()),
  };
}
export type JourneyNetwork = Awaited<ReturnType<typeof journeyNetwork>>;
