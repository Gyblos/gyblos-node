import {
  CONTROL_CODES,
  PUBLIC_RECORD_LIMITS,
} from '@gyblos/protocol/constants';
import type { ModelSelection } from '@gyblos/protocol/control-types';

import { BUYER_SELECTION } from './constants';
import type { OpenOptions, OpenRun } from './discovery-open';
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
}
export type KnownAnswers = (
  listed?: ReadonlySet<string>,
) => Promise<readonly KnownAnswer[]>;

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
  const within = (since: number | undefined, lifeMs: number) =>
    current(now(), since, lifeMs);
  const see = (listed: ReadonlySet<string>) => {
    for (const [nodeId, at] of seen)
      if (!within(at, KNOWN_SELLER.listedMs)) seen.delete(nodeId);
    for (const nodeId of listed) {
      seen.delete(nodeId);
      seen.set(nodeId, now());
    }
    for (const nodeId of [...seen.keys()].slice(0, -KNOWN_SELLER.listed))
      seen.delete(nodeId);
  };
  const recent = () => {
    answers = answers.filter(
      ({ nodeId, answeredAt }) =>
        within(answeredAt, PUBLIC_RECORD_LIMITS.presenceLifetimeMs) &&
        within(seen.get(nodeId), KNOWN_SELLER.listedMs),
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
    known: async (
      listed: ReadonlySet<string> = new Set(),
    ): Promise<readonly KnownAnswer[]> => {
      see(listed);
      if (!recent().length) return [];
      const open = new Set(await usable().catch(() => []));
      return recent()
        .filter(({ nodeId }) => open.has(nodeId))
        .map((answer) => ({
          ...answer,
          unseen: !within(seen.get(answer.nodeId), KNOWN_SELLER.lookAgainMs),
        }));
    },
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

type KnownOptions = OpenOptions & { known?: KnownAnswers };

async function wanted(
  { request, pinnedNodeId }: BuyerSelectionConfig,
  options: KnownOptions,
  listed: ReadonlySet<string>,
) {
  const answers = (await options.known?.(listed)) ?? [];
  if (request.maxAtomic === '0') return [];
  return answers.filter(
    ({ nodeId, selection }) =>
      sameModel(selection, request.selection) &&
      !listed.has(nodeId) &&
      !options.excluded?.has(nodeId) &&
      (pinnedNodeId === undefined || pinnedNodeId === nodeId),
  );
}

export async function missesKnown(
  config: BuyerSelectionConfig,
  options: KnownOptions,
  listed: ReadonlySet<string>,
) {
  return (await wanted(config, options, listed)).some(
    ({ nodeId, unseen }) =>
      unseen && !config.sellers.some((seller) => seller.nodeId === nodeId),
  );
}

export async function keepKnown(
  config: BuyerSelectionConfig,
  options: KnownOptions,
  accepted: readonly StaticControlSeller[],
  listed: ReadonlySet<string>,
  run: Pick<OpenRun, 'discovered' | 'kept'>,
  signal: AbortSignal,
) {
  for (const { owner, nodeId } of await wanted(config, options, listed)) {
    const configured = config.sellers.some(
      (seller) => seller.nodeId === nodeId,
    );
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
  if (!openRelay) return;
  const seller = {
    ...identity,
    relayUrl: openRelay,
    directAddresses: [],
    unlisted: true as const,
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
