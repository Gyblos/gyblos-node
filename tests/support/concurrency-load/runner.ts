import { loadavg } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { PAID_BUYER } from '@gyblos/buyer/constants';
import { LOOPBACK_HOST_NAMES } from '@gyblos/config';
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
import { startEngineTap, type EngineTap } from './engine-tap';
import { loopSamples } from './loop-sampler';
import { startPacedEngine } from './paced-engine';
import { askAfterLoad } from './recovery';
import { completedUsage, loadProblems, loadReport } from './report';
import { keepRigCurrent } from './rig-clock';
import {
  copyTokenizer,
  isPaidBuyer,
  loadModel,
  loadSellerConfig,
  upstreamPath,
  type LoadOptions,
} from './seller-config';
import { serviceEvidence } from './service-evidence';
import { receiptsAfter } from './stored-receipts';
import { askStreaming, type LoadAnswer } from './stream-ask';

type Buyer = Awaited<ReturnType<CliE2eHost['buyer']>>;

const LOOPBACK_NAMES: readonly string[] = LOOPBACK_HOST_NAMES;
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
    const buyer = await host.buyer([seller], (config) => {
      config.request.maxTokens = options.maxTokens;
      config.request.selection = {
        ...config.request.selection,
        modelId: loadModel(options, index),
        ...(options.engine === LOAD_ENGINES.OLLAMA
          ? { quantization: MODEL.quantization }
          : {}),
      };
      if (!isPaidBuyer(options, index)) config.request.maxAtomic = '0';
    });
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
  try {
    const upstream = options.engineUrl ?? paced?.base;
    if (!upstream) throw new Error('A real engine needs --engine-url.');
    const tap = await startEngineTap(upstream, upstreamPath(options.engine));
    try {
      return await loadThrough(options, tap);
    } finally {
      await tap.close();
    }
  } finally {
    await paced?.close();
  }
}

export function startLoadRig() {
  return cliE2eHost(
    {
      [CLI_E2E_ENV.loopFile]: LOOP_FILE,
      [CLI_E2E_ENV.loopMs]: String(LOAD.sampleMs),
    },
    undefined,
    undefined,
    LOAD.rigMs,
  );
}

async function loadThrough(options: LoadOptions, tap: EngineTap) {
  const host = await startLoadRig();
  const clock = keepRigCurrent(host);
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
    const models = new Set(
      Array.from({ length: options.buyers }, (_, index) =>
        loadModel(options, index),
      ),
    );
    for (const model of models)
      if (!(await cliE2eListed(host, seller, model)))
        throw new Error('The seller is not listed.');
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
    const storedReceipts = (count: number) =>
      receiptsAfter(
        () =>
          listReceipts({
            environment: seller.home.environment,
            role: P2P_ROLES.SELLER,
            nodeId: seller.role.nodeId,
          }),
        count,
        { tries: LOAD.receiptTries, waitMs: LOAD.settleMs },
      );
    const receipts = completedUsage(await storedReceipts(expected));
    const hostLoadAfter = loadavg();
    const calls = tap.calls.slice(before);
    const enginePeak = tap.peak();
    const transactionsDuringLoad = host.chain.sent().length - sent;
    const afterLoad = await askAfterLoad(buyers, (index) =>
      ask(index, options.rounds + 1),
    );
    const recovered = afterLoad.map((row) => row.answer);
    const allReceipts = await storedReceipts(
      expected + recovered.filter((answer) => !answer.error).length,
    );
    const pools = await Promise.all(buyers.map((buyer) => buyer.pool()));
    const channels = pools
      .flat()
      .flatMap(({ stored }) => (stored ? [stored.snapshot.channelId] : []));
    const services = await serviceEvidence({
      receipts: allReceipts.map(({ receipt }) => receipt),
      deposits: await Promise.all(
        channels.map(async (channelId) => ({
          channelId,
          heldAtomic: String(await host.chain.balance(channelId)),
        })),
      ),
    });
    const charges = chargeChecks({
      answers: [...warmup, ...answers, ...recovered],
      calls: tap.calls,
      buyerNodeIds: buyers.map((buyer) => buyer.role.nodeId),
      paid: (buyer) => isPaidBuyer(options, buyer),
      charges: sellerCharges(allReceipts),
    });
    const report = loadReport({
      warmup,
      answers,
      calls,
      enginePeak,
      limit: options.limit,
      buyerNodeIds: buyers.map((buyer) => buyer.role.nodeId),
      receipts,
      samples: await loopSamples(join(seller.home.root, LOOP_FILE), from, to),
    });
    return {
      problems: loadProblems(report, charges, afterLoad),
      hostLoad: { before: hostLoadBefore, after: hostLoadAfter },
      charges,
      services,
      options: { ...options, engineUrl: undefined, tokenizer: undefined },
      report,
      loginRenewalFailures: clock.failures(),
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
    await clock.stop();
    await host.close();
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
  const engine = member(LOAD_ENGINES, values.engine ?? LOAD_DEFAULTS.engine);
  const payment = member(
    LOAD_PAYMENTS,
    values.payment ?? LOAD_DEFAULTS.payment,
  );
  if (engine === LOAD_ENGINES.OLLAMA && payment === LOAD_PAYMENTS.MIXED)
    throw new Error('Ollama serves one offer, so it cannot be mixed.');
  const engineUrl = values['engine-url'];
  if (engineUrl && !LOOPBACK_NAMES.includes(new URL(engineUrl).hostname))
    throw new Error('The engine must be on loopback.');
  return {
    engine,
    engineUrl,
    tokenizer: values.tokenizer,
    payment,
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

if (isMain(import.meta.url, process.argv[1])) {
  const result = await runLoad(loadOptions(process.argv.slice(2)));
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (result.problems.length) process.exitCode = 1;
}
