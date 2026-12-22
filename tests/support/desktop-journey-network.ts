import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MODEL_IDS } from '@gyblos/protocol/constants';

import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eOffer,
} from './cli-e2e-host';
import { CLI_E2E_SLOW, cliE2eSlow } from './cli-e2e-slow';
import {
  buildJourneyApp,
  launchJourneyApp,
  type JourneyApp,
} from './desktop-journey-app';
import { journeyAuth } from './desktop-journey-auth';
import { JOURNEY_TIMES } from './desktop-journey-constants';
import { contractCompletion, type Completion } from './fake-openai';

export const JOURNEY_MODELS = {
  FIRST: MODEL_IDS.LLAMA_3_3_70B,
  SECOND: MODEL_IDS.GEMMA_4_26B,
  WAITED: MODEL_IDS.DEEPSEEK_V4_1_FLASH,
  INTERRUPTED: MODEL_IDS.KIMI_K3,
} as const;
const FREE_MODEL = MODEL_IDS.INKLING_2_MINI;
const FEE_PAYER_LAMPORTS = 100_000_000n;
const FUNDS = { lamports: 50_000_000n, usdc: 10_000_000n } as const;

async function journeySellers(host: Awaited<ReturnType<typeof cliE2eHost>>) {
  const completions = new Map<string, Completion>();
  const seller = (model: string, offer: CliE2eOffer) =>
    host.seller(
      offer,
      CLI_E2E_PRICES.LOW,
      FEE_PAYER_LAMPORTS,
      (response) =>
        (completions.get(model) ?? contractCompletion('ok'))(response),
      { model },
    );
  const sellers = new Map<string, Awaited<ReturnType<typeof seller>>>();
  try {
    for (const model of Object.values(JOURNEY_MODELS))
      sellers.set(model, await seller(model, CLI_E2E_OFFERS.PAID));
    sellers.set(FREE_MODEL, await seller(FREE_MODEL, CLI_E2E_OFFERS.FREE));
  } catch (error) {
    await host.close();
    throw error;
  }
  return { completions, sellers };
}

export async function journeyNetwork(directory: string) {
  const build = await buildJourneyApp(directory);
  const host = await cliE2eHost();
  const { completions, sellers } = await journeySellers(host);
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
          chain: host.chain.buyerUrl,
          index: host.index.baseUrl,
          registry: host.registry.url,
        },
        issuer: host.issuer.publicKey,
        port,
        peers,
      });
      return app;
    },
    async fund(address: string) {
      await host.chain.fund(address, FUNDS.lamports, FUNDS.usdc);
      funded += FUNDS.usdc;
      cliE2eSlow(host);
    },
    answerWith: (model: string, completion: Completion) =>
      completions.set(model, completion),
    generations: (model: string) => sellers.get(model)?.generations() ?? 0,
    charge() {
      charged += CLI_E2E_SLOW.charge;
      session += CLI_E2E_SLOW.charge;
    },
    spent: () => session,
    async truth(address: string) {
      const available = await host.chain.balance(address);
      const total = funded - charged;
      return { total, available, held: total - available };
    },
    async close() {
      clearInterval(slots);
      if (app?.running()) await app.kill();
      await auth.close();
      await host.close();
    },
  };
}
export type JourneyNetwork = Awaited<ReturnType<typeof journeyNetwork>>;
