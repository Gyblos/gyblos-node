import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { BUYER_DISCOVERY } from '@gyblos/buyer/constants';
import { discoverBuyerSellers } from '@gyblos/buyer/discovery';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import {
  freeBuyerDependencies,
  selectWinner,
} from '@gyblos/buyer/free-selection';
import { type KnownAnswers } from '@gyblos/buyer/known-sellers';
import { type ListingRenewal } from '@gyblos/buyer/listing-renewal';
import { createSnapshotCache } from '@gyblos/buyer/selection-cache';
import type { LocalSellerStats } from '@gyblos/buyer/selection-stats';
import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';

import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './buyer-discovery';
import { memoryEndpoint } from './memory-endpoint';

export type Run = Awaited<ReturnType<typeof discoveryRun>>;
export type Page = (signal?: AbortSignal) => Response | Promise<Response>;
export type Config = Parameters<typeof discoverBuyerSellers>[0];
export const WAIT_MS = 5;
export const SHARED_MS = 10_000;
export function passingClock(t: test.TestContext) {
  let passed = 0;
  const now = performance.now.bind(performance);
  t.mock.method(performance, 'now', () => now() + passed);
  return (ms: number) => {
    passed += ms;
  };
}
export const empty: Page = () => discoveryResponse([]);
export const listing =
  (...runs: Run[]): Page =>
  () =>
    discoveryResponse(runs.map((run) => run.entry));
export const refusal = new FreeSelectionFailure({
  ok: false,
  code: SELLER_SELECTION_CODES.NO_CANDIDATES,
});

export async function renewalRig(
  t: test.TestContext,
  pages: (run: Run) => Page[],
  adjust: (config: Config) => Config = (config) => config,
  free = false,
) {
  const home = await discoveryHome();
  t.after(() => home.close());
  const run = await discoveryRun(free);
  t.after(() => run.wire.close());
  const previous = process.env.GYBLOS_HOME;
  const directory = await mkdtemp(join(tmpdir(), 'buyer-renewal-'));
  process.env.GYBLOS_HOME = directory;
  t.after(async () => {
    if (previous === undefined) delete process.env.GYBLOS_HOME;
    else process.env.GYBLOS_HOME = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const queue = pages(run);
  const reads: string[] = [];
  const read = async (url: string | URL | Request, init?: RequestInit) => {
    reads.push(new URL(String(url)).searchParams.get('limit')!);
    return queue[Math.min(reads.length, queue.length) - 1]!(
      init?.signal ?? undefined,
    );
  };
  const config = adjust(run.config);
  const endpoint = memoryEndpoint(run);
  const prepared = {
    config,
    discovery: home.state,
    stats: {
      rows: new Map<string, LocalSellerStats>(),
      save: async () => {},
    },
  };
  const options = {
    endpoint,
    buyer: run.request.params.buyer,
    relayOnly: false,
    now: run.context.now,
    fetch: read,
  };
  const select = (
    renewal?: ListingRenewal,
    needs: {
      request?: Config['request'];
      route?: Parameters<typeof selectWinner>[5];
      excluded?: ReadonlySet<string>;
      signal?: AbortSignal;
      known?: KnownAnswers;
      snapshots?: ReturnType<typeof createSnapshotCache>;
    } = {},
  ) =>
    selectWinner(
      prepared,
      {
        ...options,
        renewal,
        known: needs.known,
        snapshots: needs.snapshots,
      },
      needs.excluded ?? new Set(),
      needs.signal ?? new AbortController().signal,
      needs.request ?? config.request,
      needs.route,
    );
  const unlisted = async (
    candidate: Config = config,
    options: Partial<Parameters<typeof discoverBuyerSellers>[2]> = {},
  ) => {
    let reported = false;
    await discoverBuyerSellers(candidate, home.state, {
      fetch: read,
      now: run.context.now,
      unlisted: () => {
        reported = true;
      },
      ...options,
    });
    return reported;
  };
  const freeBuyer = () => freeBuyerDependencies(prepared, options);
  const stats = () => prepared.stats.rows;
  return {
    home,
    run,
    config,
    endpoint,
    reads,
    select,
    unlisted,
    freeBuyer,
    stats,
  };
}
export const FIRST = String(BUYER_DISCOVERY.pageSize);
export const SECOND = String(BUYER_DISCOVERY.rereadPageSize);
