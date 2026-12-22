import { loadavg } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { MODEL } from '@gyblos/engine-ollama/model';
import { listReceipts } from '@gyblos/node/receipts';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { isMain } from '@gyblos/runtime';

import { CLI_E2E_ENV } from '../cli-e2e-constants';
import { cliE2eHost, type CliE2eHost } from '../cli-e2e-host';
import { cliE2eListed } from '../cli-e2e-listed';
import { chargeChecks, sellerCharges } from './charges';
import { LOAD, LOAD_DEFAULTS, LOAD_ENGINES, LOAD_PAYMENTS } from './constants';
import { diagnosticCodes } from './diagnostic-codes';
import { startEngineTap } from './engine-tap';
import { loopSamples } from './loop-sampler';
import { startPacedEngine } from './paced-engine';
import { askAfterLoad } from './recovery';
import { completedUsage, loadReport } from './report';
import {
  copyTokenizer,
  isPaidBuyer,
  loadModel,
  loadSellerConfig,
  upstreamPath,
  type LoadOptions,
} from './seller-config';
import { askStreaming, type LoadAnswer } from './stream-ask';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

const LOOP_FILE = 'event-loop.jsonl';

function question(options: LoadOptions, buyer: number, round: number) {
  const tag = `[load-b${buyer}-r${round}]`;
  const filler = Array.from(
    { length: options.promptWords },
    (_, index) => `item${buyer}x${round}x${index}`,
  ).join(' ');
  return {
    tag,
    content: `${tag} ${filler} Write a long story about traveller number ${buyer * 100 + round}.`,
  };
}

async function startBuyers(
  host: CliE2eHost,
  seller: Awaited<ReturnType<CliE2eHost['seller']>>,
  options: LoadOptions,
) {
  const buyers: Buyer[] = [];
  for (let index = 0; index < options.buyers; index++) {
    const buyer = await host.buyer(
      [seller],
      (config) => {
        config.request.maxTokens = options.maxTokens;
        config.request.selection = {
          ...config.request.selection,
          modelId: loadModel(options, index),
          ...(options.engine === LOAD_ENGINES.OLLAMA
            ? { quantization: MODEL.quantization }
            : {}),
        };
        if (!isPaidBuyer(options, index)) config.request.maxAtomic = '0';
      },
      { ownPort: true },
    );
    if (options.tokenizer)
      await copyTokenizer(options.tokenizer, buyer.home.environment);
    await buyer.start();
    buyers.push(buyer);
  }
  return buyers;
}

export async function runLoad(options: LoadOptions) {
  const paced =
    options.engine === LOAD_ENGINES.PACED
      ? await startPacedEngine(options.pacedMs)
      : undefined;
  const upstream = options.engineUrl ?? paced?.base;
  if (!upstream) throw new Error('A real engine needs --engine-url.');
  const tap = await startEngineTap(upstream, upstreamPath(options.engine));
  const host = await cliE2eHost({
    [CLI_E2E_ENV.loopFile]: LOOP_FILE,
    [CLI_E2E_ENV.loopMs]: String(LOAD.sampleMs),
  });
  const timers = [
    setInterval(() => void host.renewLogins(), LOAD.loginRenewMs),
    setInterval(() => {
      host.chain.sync();
      host.chain.vm.advance(LOAD.slotsPerTick);
    }, LOAD.chainTickMs),
  ];
  try {
    const seller = await host.seller(
      undefined,
      undefined,
      undefined,
      undefined,
      {
        engine: tap,
        config: (indexUrl, engineUrl) =>
          loadSellerConfig(options, indexUrl, engineUrl),
        prepare: async (environment) => {
          if (options.tokenizer)
            await copyTokenizer(options.tokenizer, environment);
        },
      },
    );
    const listed = await cliE2eListed(host, seller, loadModel(options, 0));
    if (!listed) throw new Error('The seller is not listed.');
    const buyers = await startBuyers(host, seller, options);
    const ask = async (index: number, round: number) => {
      const buyer = buyers[index]!;
      return askStreaming({
        ...question(options, index, round),
        url: buyer.url,
        authorization: `${PAID_BUYER.authScheme} ${await buyer.token()}`,
        model: loadModel(options, index),
        maxTokens: options.maxTokens,
        buyer: index,
        round,
      });
    };
    const warmup: LoadAnswer[] = [];
    const warmupErrors: string[] = [];
    for (const index of options.cold ? [] : buyers.keys()) {
      let answer = await ask(index, 0);
      for (let tries = 1; answer.error && tries < LOAD.warmupTries; tries++) {
        warmupErrors.push(answer.error);
        await delay(LOAD.warmupRetryMs);
        answer = await ask(index, 0);
      }
      if (answer.error) throw new Error(`Warmup failed: ${answer.error}`);
      warmup.push(answer);
    }
    const before = tap.calls.length;
    const sent = host.chain.sent().length;
    tap.resetPeak();
    const hostLoadBefore = loadavg();
    const from = performance.timeOrigin + performance.now();
    const answers = (
      await Promise.all(
        [...buyers.keys()].map(async (index) => {
          const rows: LoadAnswer[] = [];
          for (let round = 1; round <= options.rounds; round++)
            rows.push(await ask(index, round));
          return rows;
        }),
      )
    ).flat();
    const to = performance.timeOrigin + performance.now();
    const expected =
      warmup.length + answers.filter((answer) => !answer.error).length;
    const receiptsAfter = async (count: number) => {
      for (let waited = 0; ; waited++) {
        await delay(LOAD.settleMs);
        const stored = await listReceipts({
          environment: seller.home.environment,
          role: P2P_ROLES.SELLER,
          nodeId: seller.role.nodeId,
        });
        if (
          completedUsage(stored).length >= count ||
          waited >= LOAD.receiptTries
        )
          return stored;
      }
    };
    const receipts = completedUsage(await receiptsAfter(expected));
    const hostLoadAfter = loadavg();
    const calls = tap.calls.slice(before);
    const enginePeak = tap.peak();
    const transactionsDuringLoad = host.chain.sent().length - sent;
    const afterLoad = await askAfterLoad(buyers, (index) =>
      ask(index, options.rounds + 1),
    );
    const recovered = afterLoad.map((row) => row.answer);
    const allReceipts = await receiptsAfter(
      expected + recovered.filter((answer) => !answer.error).length,
    );
    return {
      hostLoad: { before: hostLoadBefore, after: hostLoadAfter },
      charges: chargeChecks({
        answers: [...warmup, ...answers, ...recovered],
        calls: tap.calls,
        buyerNodeIds: buyers.map((buyer) => buyer.role.nodeId),
        paid: (buyer) => isPaidBuyer(options, buyer),
        charges: sellerCharges(allReceipts),
      }),
      options: { ...options, engineUrl: undefined, tokenizer: undefined },
      report: loadReport({
        warmup,
        answers,
        calls,
        enginePeak,
        buyerNodeIds: buyers.map((buyer) => buyer.role.nodeId),
        receipts,
        samples: await loopSamples(join(seller.home.root, LOOP_FILE), from, to),
      }),
      warmupErrors,
      receipts: { expected, stored: receipts.length },
      diagnostics: await diagnosticCodes([
        { environment: seller.home.environment, role: P2P_ROLES.SELLER },
        ...buyers.map((buyer) => ({
          environment: buyer.home.environment,
          role: P2P_ROLES.BUYER,
        })),
      ]),
      engineCalls: calls.map(({ text, ...call }) => ({
        ...call,
        characters: text.length,
      })),
      transactionsDuringLoad,
      afterLoad: afterLoad.map(({ answer, ...row }) => ({
        ...row,
        tag: answer.tag,
      })),
      answers: answers.map(({ text, ...row }) => ({
        ...row,
        characters: text.length,
      })),
    };
  } finally {
    for (const timer of timers) clearInterval(timer);
    await host.close();
    await paced?.close();
  }
}

function member<T extends string>(values: Record<string, T>, value: string): T {
  const found = Object.values(values).find((entry) => entry === value);
  if (!found) throw new Error(`Unknown value: ${value}`);
  return found;
}

function integer(value: string | undefined, fallback: number) {
  const parsed = Number(value ?? fallback);
  if (!Number.isSafeInteger(parsed) || parsed < 0)
    throw new Error(`Not a whole number: ${value}`);
  return parsed;
}

export function loadOptions(argv: readonly string[]): LoadOptions {
  const text = { type: 'string' } as const;
  const { values } = parseArgs({
    args: [...argv],
    options: {
      engine: text,
      'engine-url': text,
      tokenizer: text,
      payment: text,
      buyers: text,
      rounds: text,
      'max-tokens': text,
      'prompt-words': text,
      'context-tokens': text,
      'paced-ms': text,
      limit: text,
      cold: { type: 'boolean' },
      'requests-per-minute': text,
    },
  });
  return {
    engine: member(LOAD_ENGINES, values.engine ?? LOAD_DEFAULTS.engine),
    engineUrl: values['engine-url'],
    tokenizer: values.tokenizer,
    payment: member(LOAD_PAYMENTS, values.payment ?? LOAD_DEFAULTS.payment),
    buyers: integer(values.buyers, LOAD_DEFAULTS.buyers),
    rounds: integer(values.rounds, LOAD_DEFAULTS.rounds),
    maxTokens: integer(values['max-tokens'], LOAD_DEFAULTS.maxTokens),
    promptWords: integer(values['prompt-words'], LOAD_DEFAULTS.promptWords),
    contextTokens: integer(
      values['context-tokens'],
      LOAD_DEFAULTS.contextTokens,
    ),
    pacedMs: integer(values['paced-ms'], LOAD_DEFAULTS.pacedMs),
    cold: values.cold ?? false,
    requestsPerMinute:
      values['requests-per-minute'] === undefined
        ? undefined
        : integer(values['requests-per-minute'], 1),
    limit: values.limit === undefined ? undefined : integer(values.limit, 1),
  };
}

if (isMain(import.meta.url, process.argv[1]))
  process.stdout.write(
    JSON.stringify(await runLoad(loadOptions(process.argv.slice(2))), null, 2) +
      '\n',
  );
