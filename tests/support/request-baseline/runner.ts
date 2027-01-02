import { arch, cpus, loadavg, platform, totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { SELLER_LIMIT_CEILINGS } from '@gyblos/node/constants';
import { isMain } from '@gyblos/runtime';

import { CLI_E2E_ENV } from '../cli-e2e-constants';
import {
  CLI_E2E_OFFERS,
  CLI_E2E_PRICES,
  cliE2eHost,
  type CliE2eOffer,
} from '../cli-e2e-host';
import { cliE2eSellerConfig } from '../cli-e2e-setup';
import { LOAD } from '../concurrency-load/constants';
import {
  BASELINE,
  BASELINE_DEFAULTS,
  BASELINE_LIMITS,
  BASELINE_PATHS,
  type BaselinePath,
} from './constants';
import { startBaselineEngine, type EnginePace } from './engine';
import {
  ask,
  channelOf,
  measured,
  readCounts,
  recordTimings,
  visibleText,
  type Buyer,
  type Rig,
  type Seller,
} from './measure';
import {
  baselineProblems,
  baselineReport,
  pairedOverhead,
  spread,
  type BaselineSample,
} from './report';
import { baselineTable } from './table';

const RATE_ROWS = [
  '[limits]',
  `requests_per_minute = ${SELLER_LIMIT_CEILINGS.requestsPerMinute}`,
  `global_requests_per_minute = ${SELLER_LIMIT_CEILINGS.requestsPerMinute * LOAD.globalPerConnections}`,
];
export interface BaselineOptions extends EnginePace {
  rounds: number;
  repeats: number;
  overhead: number;
  chainReadMs: number;
  sellerMessageMs: number;
}

function sellerConfig(offer: CliE2eOffer) {
  return (indexUrl: string, engineUrl: string) =>
    cliE2eSellerConfig(
      SOLANA_NETWORKS.MAINNET,
      indexUrl,
      engineUrl,
      offer,
      CLI_E2E_PRICES.LOW,
      { freeTokens: { daily: LOAD.freeCap, buyer: LOAD.buyerCap } },
    ).replace('[[offers]]', [...RATE_ROWS, '[[offers]]'].join('\n'));
}

async function measuredBuyer(
  rig: Rig,
  seller: Seller,
  paths: readonly BaselinePath[],
  round: number,
  options: BaselineOptions,
) {
  const buyer = await rig.host.buyer([seller]);
  await recordTimings(buyer);
  const before = await readCounts(rig, buyer);
  rig.signal.throwIfAborted();
  await buyer.start();
  const ready = await readCounts(rig, buyer);
  const channel = await channelOf(buyer, rig);
  const samples: BaselineSample[] = [];
  for (const path of paths)
    samples.push(await measured(rig, buyer, round, path, options.tokens));
  await buyer.current().stop();
  const cli =
    paths[0] === BASELINE_PATHS.FREE_FIRST
      ? await visibleText(rig, buyer, seller)
      : null;
  return {
    samples,
    cli,
    preparation: {
      round,
      path: paths[0]!,
      chainReads: ready.chain - before.chain,
      transactions: ready.sent - before.sent,
      channel: channel.id,
    },
  };
}

async function measuredOverhead(
  rig: Rig,
  seller: Seller,
  options: BaselineOptions,
) {
  if (options.overhead === 0) return null;
  const start = async (debug: boolean) => {
    const buyer = await rig.host.buyer([seller]);
    if (debug) await recordTimings(buyer);
    rig.signal.throwIfAborted();
    await buyer.start();
    return buyer;
  };
  const quiet = await start(false);
  const debug = await start(true);
  const next = async (buyer: Buyer) => {
    const answer = await ask(rig, buyer, rig.nextTag(), options.tokens);
    await delay(rig.requestGapMs, undefined, { signal: rig.signal });
    return answer;
  };
  const warm = pairedOverhead([
    { off: await next(quiet), on: await next(debug) },
  ]);
  const pairs = [];
  for (let index = 0; index < options.overhead; index++) {
    if (index % 2 === 0) {
      const off = await next(quiet);
      pairs.push({ off, on: await next(debug) });
    } else {
      const on = await next(debug);
      pairs.push({ off: await next(quiet), on });
    }
  }
  const measuredPairs = pairedOverhead(pairs);
  return {
    ...measuredPairs,
    problems: [
      ...warm.problems.map((problem) => `first answer, ${problem}`),
      ...measuredPairs.problems,
    ],
  };
}

async function throughRig(rig: Rig, options: BaselineOptions) {
  const { host, engine } = rig;
  const [free, paid] = rig.sellers;
  if (!free || !paid) throw new Error('The baseline needs two sellers.');
  const repeated = (first: BaselinePath, repeat: BaselinePath) => [
    first,
    ...Array.from({ length: options.repeats }, () => repeat),
  ];
  const buyers = [];
  for (let round = 1; round <= options.rounds; round++) {
    const order = [
      [free, repeated(BASELINE_PATHS.FREE_FIRST, BASELINE_PATHS.FREE_REPEAT)],
      [paid, repeated(BASELINE_PATHS.PAID_OPEN, BASELINE_PATHS.PAID_REUSE)],
    ] as const;
    for (const [seller, paths] of round % 2 === 1
      ? order
      : [...order].reverse())
      buyers.push(await measuredBuyer(rig, seller, paths, round, options));
  }
  const overhead = await measuredOverhead(rig, free, options);
  const samples = buyers.flatMap((buyer) => buyer.samples);
  const cli = buyers.flatMap((buyer) => buyer.cli ?? []);
  return {
    problems: [
      ...baselineProblems(samples),
      ...(overhead?.problems ?? []),
      ...(cli.every((row) => row.answered && row.firstTextMs !== null)
        ? []
        : ['a terminal chat showed no answer']),
      ...(host.chain.errors().length ? ['the local chain had errors'] : []),
      ...(host.externalBlocked() ? ['an external call was attempted'] : []),
    ],
    paths: baselineReport(samples),
    terminal: {
      firstTextMs: spread(cli.map((row) => row.firstTextMs)),
      beforeEngineMs: spread(cli.map((row) => row.beforeEngineMs)),
    },
    preparation: buyers.map((buyer) => buyer.preparation),
    overhead,
    engineCalls: engine.total(),
    samples,
  };
}

export async function runBaseline(
  options: BaselineOptions,
  signal: AbortSignal = new AbortController().signal,
) {
  const engine = await startBaselineEngine(options);
  const hostLoad = { before: loadavg(), after: [0, 0, 0] };
  const host = await cliE2eHost(
    {
      [CLI_E2E_ENV.chainReadMs]: String(options.chainReadMs),
      [CLI_E2E_ENV.sellerMessageMs]: String(options.sellerMessageMs),
      [CLI_E2E_ENV.pollMs]: String(LOAD.rigMs),
    },
    undefined,
    undefined,
    LOAD.rigMs,
  );
  try {
    const sellers: Seller[] = [];
    for (const offer of [CLI_E2E_OFFERS.FREE, CLI_E2E_OFFERS.PAID]) {
      signal.throwIfAborted();
      sellers.push(
        await host.seller(offer, undefined, undefined, undefined, {
          engine,
          config: sellerConfig(offer),
        }),
      );
    }
    const names = new Map<string, string>();
    let tags = 0;
    const result = await throughRig(
      {
        host,
        engine,
        sellers,
        signal,
        requestGapMs: BASELINE.requestGapMs + options.chainReadMs,
        nextTag: () => `[baseline-${++tags}]`,
        channelName(id) {
          const name = names.get(id) ?? `channel-${names.size + 1}`;
          names.set(id, name);
          return name;
        },
      },
      options,
    );
    hostLoad.after = loadavg();
    return {
      ...result,
      options,
      machine: {
        platform: platform(),
        arch: arch(),
        cpu: cpus()[0]?.model ?? 'unknown',
        cores: cpus().length,
        memoryGib: Math.round(totalmem() / 1024 ** 3),
        node: process.version,
        hostLoad,
      },
    };
  } finally {
    await host.close();
  }
}

function integer(
  value: string | undefined,
  fallback: number,
  most: number,
  least = 0,
) {
  const parsed = value === '' ? Number.NaN : Number(value ?? fallback);
  if (!Number.isSafeInteger(parsed) || parsed < least || parsed > most)
    throw new Error(`Not a whole number from ${least} to ${most}: ${value}`);
  return parsed;
}

export function baselineOptions(argv: readonly string[]) {
  const text = { type: 'string' } as const;
  const { values } = parseArgs({
    args: [...argv],
    options: {
      rounds: text,
      repeats: text,
      overhead: text,
      'chain-read-ms': text,
      'seller-message-ms': text,
      'engine-first-ms': text,
      'engine-every-ms': text,
      tokens: text,
      json: { type: 'boolean' },
    },
  });
  const defaults = BASELINE_DEFAULTS;
  const delayOf = (value: string | undefined, fallback: number) =>
    integer(value, fallback, BASELINE_LIMITS.delayMs);
  const options: BaselineOptions = {
    rounds: integer(values.rounds, defaults.rounds, BASELINE_LIMITS.rounds, 1),
    repeats: integer(
      values.repeats,
      defaults.repeats,
      BASELINE_LIMITS.repeats,
      1,
    ),
    overhead: integer(
      values.overhead,
      defaults.overhead,
      BASELINE_LIMITS.overhead,
    ),
    chainReadMs: delayOf(values['chain-read-ms'], defaults.chainReadMs),
    sellerMessageMs: delayOf(
      values['seller-message-ms'],
      defaults.sellerMessageMs,
    ),
    engineFirstMs: delayOf(values['engine-first-ms'], defaults.engineFirstMs),
    engineEveryMs: delayOf(values['engine-every-ms'], defaults.engineEveryMs),
    tokens: integer(values.tokens, defaults.tokens, BASELINE_LIMITS.tokens, 2),
  };
  return { options, json: values.json ?? false };
}

export function onlyStopped(error: unknown, signal: AbortSignal) {
  return (
    signal.aborted && error instanceof Error && error.name === 'AbortError'
  );
}

async function main() {
  const { options, json } = baselineOptions(process.argv.slice(2));
  const stop = new AbortController();
  for (const name of ['SIGINT', 'SIGTERM'] as const)
    process.on(name, () => stop.abort());
  const result = await runBaseline(options, stop.signal).catch(
    (error: unknown) => {
      if (!onlyStopped(error, stop.signal)) throw error;
      return null;
    },
  );
  if (!result) {
    process.stderr.write('Stopped; no result.\n');
    process.exitCode = 1;
    return;
  }
  const { samples, paths, ...summary } = result;
  process.stdout.write(
    json
      ? JSON.stringify(result, null, 2) + '\n'
      : `${baselineTable(paths)}\n\n${JSON.stringify(
          { ...summary, requests: samples.length },
          null,
          2,
        )}\n`,
  );
  if (result.problems.length) process.exitCode = 1;
}

if (isMain(import.meta.url, process.argv[1])) await main();
