import { setTimeout as delay } from 'node:timers/promises';

import { BUYER_TRANSPORT } from '@gyblos/config/network';
import {
  CONTROL_CODES,
  PUBLIC_RECORD_LIMITS,
} from '@gyblos/protocol/constants';
import type { ModelSelection } from '@gyblos/protocol/control-types';

import { BUYER_DISCOVERY, BUYER_SELECTION } from './constants';
import {
  canDiscoverOpen,
  type OpenOptions,
  type OpenRun,
} from './discovery-open';
import type { BuyerDiscoveryState } from './discovery-storage';
import type { SnapshotCache } from './selection-cache';
import type {
  BuyerSelectionConfig,
  StaticControlSeller,
} from './selection-config';
import type { SellerFailure, SellerFailureReporter } from './seller-failures';

export interface KnownAnswer {
  owner: string;
  nodeId: string;
  selection: ModelSelection;
  answeredAt: number;
  unseen?: boolean;
  lost?: boolean;
}
export type KnownAnswers = ((
  listed?: ReadonlySet<string>,
) => Promise<readonly KnownAnswer[]>) & {
  hidden?: Set<string>;
  answered?: () => boolean;
};

interface ExecutingManager<
  Quote extends { offer: Omit<KnownAnswer, 'answeredAt'> },
  Rest extends unknown[],
  Result,
> {
  execute(quote: Quote, ...rest: Rest): Promise<Result>;
}

export function sameModel(first: ModelSelection, second: ModelSelection) {
  return (
    first.modelId === second.modelId &&
    first.variant === second.variant &&
    first.quantization === second.quantization
  );
}

const KNOWN_SELLER = {
  listedMs: 600_000,
  lookAgainMs: 300_000,
  listed: 4096,
} as const;
const ANSWERED_CODES: ReadonlySet<string> = new Set(
  Object.values(CONTROL_CODES).filter(
    (code) => code !== CONTROL_CODES.CANCELLED,
  ),
);

const current = (at: number, since: number | undefined, lifeMs: number) =>
  since !== undefined && since <= at && at < since + lifeMs;

export function answeredSellers(
  usable: () => Promise<readonly string[]>,
  now: () => number = Date.now,
) {
  let answers: readonly KnownAnswer[] = [];
  const seen = new Map<string, number>();
  const hidden = new Set<string>();
  const within = (since: number | undefined, lifeMs: number) =>
    current(now(), since, lifeMs);
  const see = (listed: ReadonlySet<string>) => {
    for (const nodeId of listed) {
      seen.delete(nodeId);
      seen.set(nodeId, now());
      hidden.delete(nodeId);
    }
    for (const nodeId of [...seen.keys()].slice(0, -KNOWN_SELLER.listed))
      seen.delete(nodeId);
  };
  const recent = () => {
    answers = answers.filter(({ answeredAt }) =>
      within(answeredAt, PUBLIC_RECORD_LIMITS.presenceLifetimeMs),
    );
    return answers;
  };
  const record = ({
    owner,
    nodeId,
    selection,
  }: Omit<KnownAnswer, 'answeredAt'>) => {
    answers = [
      { owner, nodeId, selection, answeredAt: now() },
      ...recent().filter(
        (held) =>
          held.nodeId !== nodeId || !sameModel(held.selection, selection),
      ),
    ];
  };
  return {
    known: Object.assign(
      async (listed: ReadonlySet<string> = new Set()) => {
        see(listed);
        if (!recent().length) return [];
        const open = new Set(await usable().catch(() => []));
        return recent()
          .filter(({ nodeId }) => open.has(nodeId))
          .map((answer) => ({
            ...answer,
            unseen: !within(seen.get(answer.nodeId), KNOWN_SELLER.lookAgainMs),
            lost: !within(seen.get(answer.nodeId), KNOWN_SELLER.listedMs),
          }));
      },
      { hidden, answered: () => recent().length > 0 },
    ),
    watching<Options extends { onSellerFailure?: SellerFailureReporter }>(
      options: Options,
    ): Options {
      const onSellerFailure = (failure: SellerFailure) => {
        if (!ANSWERED_CODES.has(failure.code))
          answers = answers.filter(({ nodeId }) => nodeId !== failure.nodeId);
        return options.onSellerFailure?.(failure);
      };
      return { ...options, onSellerFailure };
    },
    recording<
      Quote extends { offer: Omit<KnownAnswer, 'answeredAt'> },
      Rest extends unknown[],
      Result,
      Manager extends ExecutingManager<Quote, Rest, Result>,
    >(manager: Manager & ExecutingManager<Quote, Rest, Result>): Manager {
      return {
        ...manager,
        async execute(quote: Quote, ...rest: Rest) {
          const result = await manager.execute(quote, ...rest);
          record(quote.offer);
          return result;
        },
      };
    },
  };
}

type KnownOptions = OpenOptions & {
  seen?: ReadonlySet<string>;
  known?: KnownAnswers;
  lookAgain?: () => boolean;
};

async function wanted(
  { request, pinnedNodeId }: BuyerSelectionConfig,
  options: KnownOptions,
  listed: ReadonlySet<string>,
) {
  const answers = (await options.known?.(options.seen ?? listed)) ?? [];
  if (request.maxAtomic === '0') return [];
  return answers.filter(
    ({ nodeId, selection }) =>
      sameModel(selection, request.selection) &&
      !listed.has(nodeId) &&
      !options.excluded?.has(nodeId) &&
      (pinnedNodeId === undefined || pinnedNodeId === nodeId),
  );
}

async function missesKnown(
  config: BuyerSelectionConfig,
  options: KnownOptions,
  listed: ReadonlySet<string>,
) {
  if (!canDiscoverOpen(config.discovery, options)) return false;
  const missed = (await wanted(config, options, listed)).some(
    ({ nodeId, unseen }) =>
      unseen && !config.sellers.some((seller) => seller.nodeId === nodeId),
  );
  return missed && (options.lookAgain?.() ?? true);
}

type ReadOptions = KnownOptions & {
  pageSize?: number;
  timeoutMs?: number;
  indexRead?: (complete: boolean) => void;
};

export async function readListed<Options extends ReadOptions>(
  config: BuyerSelectionConfig,
  options: Options,
  listed: ReadonlySet<string>,
  read: (options: Options, signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal,
) {
  const timeoutMs = BUYER_DISCOVERY.rereadTimeoutMs;
  const began = performance.now();
  const complete = await read(options, signal);
  if (
    options.pageSize === undefined &&
    performance.now() - began <= timeoutMs &&
    (await missesKnown(config, options, listed))
  ) {
    await delay(BUYER_DISCOVERY.renewalWaitMs, undefined, { signal });
    const pageSize = BUYER_DISCOVERY.rereadPageSize;
    await read(
      { ...options, indexRead: undefined, pageSize, timeoutMs },
      AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    ).catch(() => signal.throwIfAborted());
  }
  return complete;
}

export async function keepKnown(
  config: BuyerSelectionConfig,
  options: KnownOptions,
  accepted: readonly StaticControlSeller[],
  listed: ReadonlySet<string>,
  run: Pick<OpenRun, 'discovered' | 'kept' | 'hidden'>,
  signal: AbortSignal,
  state: Pick<BuyerDiscoveryState, 'knownIroh'>,
) {
  run.hidden = options.known?.hidden;
  for (const { owner, nodeId, lost } of await wanted(config, options, listed)) {
    if (lost) continue;
    const configured = config.sellers.some(
      (seller) => seller.nodeId === nodeId,
    );
    if (
      !configured &&
      config.discovery?.transport === BUYER_TRANSPORT.AUTO &&
      !state.knownIroh({ nodeId, owner })
    )
      continue;
    const seller = configured
      ? accepted.find((held) => held.nodeId === nodeId && held.owner === owner)
      : await openKnown(config, options, { owner, nodeId }, signal);
    if (!seller) continue;
    run.kept.add(nodeId);
    if (!configured) run.discovered.set(nodeId, seller);
  }
}

async function openKnown(
  config: BuyerSelectionConfig,
  { verifyIdentity, openRelay }: OpenOptions,
  identity: Pick<StaticControlSeller, 'owner' | 'nodeId'>,
  signal: AbortSignal,
): Promise<StaticControlSeller | undefined> {
  if (!config.discovery?.open || !config.identity || !verifyIdentity) return;
  if (!openRelay || config.discovery.transport === BUYER_TRANSPORT.HTTPS)
    return;
  const seller = {
    ...identity,
    relayUrl: openRelay,
    directAddresses: [],
  };
  return (await verifyIdentity(seller, signal)) ? seller : undefined;
}

export function askWithin(
  config: Pick<BuyerSelectionConfig, 'unlisted' | 'quoteWindowMs'>,
  dependencies: { snapshots?: Pick<SnapshotCache, 'drop'>; windowMs?: number },
  { nodeId }: Pick<StaticControlSeller, 'nodeId'>,
  deadline: AbortSignal,
) {
  if (!config.unlisted?.has(nodeId)) return deadline;
  dependencies.snapshots?.drop(nodeId);
  const askMs =
    config.quoteWindowMs ?? dependencies.windowMs ?? BUYER_SELECTION.windowMs;
  return AbortSignal.any([deadline, AbortSignal.timeout(askMs)]);
}
