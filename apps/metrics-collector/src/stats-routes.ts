// Owns the public stats routes: parse the day range (and NodeId), call the stats use case, answer it
// cacheable. Bad input answers 400 INVALID_QUERY; no read port answers 503 COLLECTOR_UNAVAILABLE.
import type { Context, Hono } from 'hono';

import { controlIdentifier } from '@gyblos/protocol/control-validation';

import {
  AGGREGATES,
  COLLECTOR_ERRORS,
  COLLECTOR_HEADER_VALUES,
  COLLECTOR_HEADERS,
  COLLECTOR_ROUTES,
  COLLECTOR_STATUS,
  STATS_QUERY,
} from './constants';
import { dayBounds, dayOfTime, dayRange, type DayRange } from './days';
import { rejection } from './http';
import {
  modelStats,
  networkStats,
  sellerStats,
  type StatsEnvelope,
} from './stats';
import { chainStats, chainWindowStats } from './stats-chain';
import {
  chainChannelList,
  parseChainChannelQuery,
  type ChainChannelReader,
} from './stats-chain-channels';
import { CHAIN_CHANNEL_LIST } from './stats-chain-channels-constants';
import {
  chainTransactions,
  parseChainTxQuery,
  type ChainTxReader,
} from './stats-chain-txs';
import type { ModelIdentity, StatsReader, StatsResource } from './stats-store';
import {
  modelWindowStats,
  networkWindowStats,
  sellerWindowStats,
  type WindowEnvelope,
} from './stats-window';
import { isWindowQuery, parseWindow, type StatsWindow } from './windows';

const NODE_ID = /^[0-9a-f]{64}$/;

async function requestedRange(
  context: Context,
  reader: StatsReader,
  resource: StatsResource,
  now: number,
): Promise<DayRange | undefined> {
  const nodeId = context.req.param('nodeId') ?? '';
  if (resource === COLLECTOR_ROUTES.STATS_SELLER && !NODE_ID.test(nodeId))
    return undefined;
  const mode = context.req.queries(STATS_QUERY.range);
  const from = context.req.query(STATS_QUERY.from);
  const to = context.req.query(STATS_QUERY.to);
  if (!mode) return dayRange(from, to, now);
  const today = dayOfTime(now);
  const end = dayBounds(to ?? today);
  if (
    mode.length !== 1 ||
    mode[0] !== AGGREGATES.allTimeRange ||
    from !== undefined ||
    (context.req.queries(STATS_QUERY.to)?.length ?? 0) > 1 ||
    !end ||
    end.day > today
  )
    return undefined;
  if (paginationLimit(context) === null) return undefined;
  const before = context.req.query(STATS_QUERY.before);
  if (before !== undefined && !dayBounds(before)) return undefined;
  const first = await reader.firstDay(resource, end.day, nodeId);
  return {
    from: first ?? end.day,
    to: end.day,
    range: AGGREGATES.allTimeRange,
    historyAvailable: first !== null,
  };
}

function paginateDays(body: unknown, context: Context) {
  const limit = paginationLimit(context);
  if (
    limit === undefined ||
    limit === null ||
    context.req.query(STATS_QUERY.range) !== AGGREGATES.allTimeRange
  )
    return;
  const envelope = body as { days?: { day: string }[]; before?: string };
  if (!Array.isArray(envelope.days)) return;
  const before = context.req.query(STATS_QUERY.before);
  const eligible =
    before === undefined
      ? envelope.days
      : envelope.days.filter((row) => row.day < before);
  const page = eligible.slice(-limit);
  envelope.days = page;
  delete envelope.before;
  const first = page[0]?.day;
  if (first !== undefined && eligible.length > page.length)
    envelope.before = first;
}

function paginationLimit(context: Context): number | undefined | null {
  const raw = context.req.query(STATS_QUERY.limit);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return parsed >= 1 && parsed <= AGGREGATES.maxRangeDays ? parsed : null;
}

type DayAnswer = (
  reader: StatsReader,
  range: DayRange,
  context: Context,
) => Promise<StatsEnvelope | undefined>;
type WindowAnswer = (
  reader: StatsReader,
  window: StatsWindow,
  context: Context,
) => Promise<WindowEnvelope>;

function requestedWindow(
  context: Context,
  resource: StatsResource,
  now: number,
): StatsWindow | undefined {
  const nodeId = context.req.param('nodeId') ?? '';
  return resource === COLLECTOR_ROUTES.STATS_SELLER && !NODE_ID.test(nodeId)
    ? undefined
    : parseWindow(
        new URL(context.req.url),
        now,
        resource !== COLLECTOR_ROUTES.STATS_MODELS,
      );
}

function register(
  app: Hono,
  reader: StatsReader | undefined,
  now: () => number,
  resource: StatsResource,
  answers: { day: DayAnswer; window: WindowAnswer },
) {
  async function read(context: Context, stats: StatsReader) {
    if (isWindowQuery(new URL(context.req.url))) {
      const window = requestedWindow(context, resource, now());
      return window && answers.window(stats, window, context);
    }
    const range = await requestedRange(context, stats, resource, now());
    return range && answers.day(stats, range, context);
  }
  app.get(resource, async (context) => {
    if (!reader) return rejection(context, COLLECTOR_ERRORS.UNAVAILABLE);
    const body = await read(context, reader);
    if (!body) return rejection(context, COLLECTOR_ERRORS.INVALID_QUERY);
    paginateDays(body, context);
    context.header(
      COLLECTOR_HEADERS.CACHE_CONTROL,
      COLLECTOR_HEADER_VALUES.PUBLIC_STATS,
    );
    return context.json(body, COLLECTOR_STATUS.OK);
  });
}

function exactModelQuery(context: Context): ModelIdentity | undefined | null {
  const present = [
    STATS_QUERY.model,
    STATS_QUERY.variant,
    STATS_QUERY.quantization,
  ].some((key) => context.req.query(key) !== undefined);
  if (!present) return undefined;
  const one = (key: string) => {
    const all = context.req.queries(key) ?? [];
    if (all.length !== 1 || all[0] === '') return undefined;
    try {
      return controlIdentifier(all[0]);
    } catch {
      return undefined;
    }
  };
  const modelId = one(STATS_QUERY.model);
  const variant = one(STATS_QUERY.variant);
  const quantization = one(STATS_QUERY.quantization);
  if (modelId === undefined) return null;
  if (
    context.req.query(STATS_QUERY.variant) !== undefined &&
    variant === undefined
  )
    return null;
  if (
    context.req.query(STATS_QUERY.quantization) !== undefined &&
    quantization === undefined
  )
    return null;
  return {
    modelId,
    variant: variant ?? null,
    quantization: quantization ?? null,
  };
}

export function statsRoutes(
  app: Hono,
  reader: StatsReader | undefined,
  now: () => number,
  chain: {
    chainTransactions?: ChainTxReader;
    chainChannels?: ChainChannelReader;
  },
) {
  const chainTxs = chain.chainTransactions;
  const nodeId = (context: Context) => context.req.param('nodeId') ?? '';
  const routes: [StatsResource, DayAnswer, WindowAnswer][] = [
    [
      COLLECTOR_ROUTES.STATS_NETWORK,
      (stats, range) => networkStats(stats, range, dayOfTime(now())),
      (stats, window) => networkWindowStats(stats, window, now()),
    ],
    [
      COLLECTOR_ROUTES.STATS_MODELS,
      async (stats, range, context) => {
        const exact = exactModelQuery(context);
        if (exact === null) return undefined;
        return modelStats(stats, range, exact);
      },
      modelWindowStats,
    ],
    [
      COLLECTOR_ROUTES.STATS_CHAIN,
      chainStats,
      (stats, window) => chainWindowStats(stats, window, now()),
    ],
    [
      COLLECTOR_ROUTES.STATS_SELLER,
      (stats, range, context) => sellerStats(stats, nodeId(context), range),
      (stats, window, context) =>
        sellerWindowStats(stats, nodeId(context), window, now()),
    ],
  ];
  for (const [resource, day, window] of routes)
    register(app, reader, now, resource, { day, window });
  chainChannelRoute(app, chain.chainChannels);
  app.get(COLLECTOR_ROUTES.STATS_CHAIN_TXS, async (context) => {
    if (!chainTxs) return rejection(context, COLLECTOR_ERRORS.UNAVAILABLE);
    const url = new URL(context.req.url);
    const query = parseChainTxQuery(url.searchParams);
    if (!query || url.search.slice(1) !== url.searchParams.toString())
      return rejection(context, COLLECTOR_ERRORS.INVALID_QUERY);
    const body = await chainTransactions(chainTxs, query);
    context.header(
      COLLECTOR_HEADERS.CACHE_CONTROL,
      COLLECTOR_HEADER_VALUES.PUBLIC_STATS,
    );
    return context.json(body, COLLECTOR_STATUS.OK);
  });
}

function chainChannelRoute(app: Hono, reader: ChainChannelReader | undefined) {
  app.get(CHAIN_CHANNEL_LIST.route, async (context) => {
    if (!reader) return rejection(context, COLLECTOR_ERRORS.UNAVAILABLE);
    const url = new URL(context.req.url);
    const query = parseChainChannelQuery(url.searchParams);
    if (!query || url.search.slice(1) !== url.searchParams.toString())
      return rejection(context, COLLECTOR_ERRORS.INVALID_QUERY);
    const body = await chainChannelList(reader, query);
    context.header(
      COLLECTOR_HEADERS.CACHE_CONTROL,
      COLLECTOR_HEADER_VALUES.PUBLIC_STATS,
    );
    return context.json(body, COLLECTOR_STATUS.OK);
  });
}
