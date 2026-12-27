import { bounded } from '@gyblos/node/operation';

import { BUYER_SELECTION } from './constants';
import type { VerifiedSelectionDependencies } from './selection';
import type { StaticControlSeller } from './selection-config';
import { BUYER_SELECTION_REFRESH } from './selection-refresh-constants';
import { connectBefore, verifiedSnapshot } from './selection-snapshots';

export interface RefreshWork {
  snapshot: (signal: AbortSignal, released: () => void) => Promise<boolean>;
  identity?: (signal: AbortSignal) => Promise<boolean>;
}
export interface SelectionRefresh {
  begin(nodeId?: string, signal?: AbortSignal): Promise<() => void>;
  used(seller: StaticControlSeller, work: RefreshWork): void;
  tick(): Promise<void>;
  close(): Promise<void>;
}

export function createSelectionRefresh(
  now: () => number = Date.now,
): SelectionRefresh {
  const sellers: Sellers = new Map();
  const turns = new Map<string, Promise<unknown>>();
  const closing = new AbortController();
  let selecting = 0;
  let yielding = new AbortController();
  let reading: Promise<void> | undefined;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
  };
  async function run() {
    for (const [nodeId, entry] of [...sellers]) {
      if (selecting || closing.signal.aborted) return;
      if (now() - entry.usedAt > BUYER_SELECTION_REFRESH.idleMs) {
        sellers.delete(nodeId);
        continue;
      }
      const kept = await refreshed(entry.work).catch(() => false);
      if (!kept && sellers.get(nodeId) === entry) sellers.delete(nodeId);
    }
    if (!sellers.size) stop();
  }
  async function refreshed(work: RefreshWork) {
    if (!(await step(work.identity, closing.signal))) return false;
    if (selecting) return true;
    const { signal } = yielding;
    const { held, release } = latch();
    reading = held;
    const read = (stepSignal: AbortSignal) =>
      work.snapshot(stepSignal, release);
    try {
      return await step(read, closing.signal, signal).then(
        (ok) => ok || signal.aborted,
        () => signal.aborted,
      );
    } finally {
      release();
      reading = undefined;
    }
  }
  const tick = () =>
    (running ??= run().finally(() => {
      running = undefined;
    }));
  return {
    async begin(nodeId, signal = closing.signal) {
      selecting++;
      yielding.abort();
      yielding = new AbortController();
      const leave = await sellerTurn(turns, nodeId, signal);
      await reading;
      return once(() => {
        selecting--;
        leave();
      });
    },
    used(seller, work) {
      if (closing.signal.aborted) return;
      remember(sellers, seller.nodeId, { usedAt: now(), work });
      if (timer) return;
      timer = setInterval(
        () => void tick(),
        BUYER_SELECTION_REFRESH.intervalMs,
      );
      timer.unref();
    },
    tick,
    async close() {
      closing.abort();
      stop();
      sellers.clear();
      await running;
    },
  };
}

function once(run: () => void) {
  let done = false;
  return () => {
    if (!done) run();
    done = true;
  };
}

function latch() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

async function sellerTurn(
  turns: Map<string, Promise<unknown>>,
  nodeId: string | undefined,
  signal: AbortSignal,
) {
  const { held, release } = latch();
  if (nodeId === undefined) return release;
  const before = turns.get(nodeId);
  const turn = Promise.all([before, held]);
  turns.set(nodeId, turn);
  void turn.then(() => {
    if (turns.get(nodeId) === turn) turns.delete(nodeId);
  });
  if (before) await bounded(before, signal).catch(() => undefined);
  return release;
}

type Sellers = Map<string, { usedAt: number; work: RefreshWork }>;
function remember(
  sellers: Sellers,
  nodeId: string,
  entry: { usedAt: number; work: RefreshWork },
) {
  sellers.delete(nodeId);
  sellers.set(nodeId, entry);
  for (const oldest of sellers.keys()) {
    if (sellers.size <= BUYER_SELECTION_REFRESH.sellers) break;
    sellers.delete(oldest);
  }
}

const step = async (
  work: ((signal: AbortSignal) => Promise<boolean>) | undefined,
  ...signals: AbortSignal[]
) =>
  !work ||
  work(
    AbortSignal.any([
      ...signals,
      AbortSignal.timeout(BUYER_SELECTION.snapshotMs),
    ]),
  );

const REFRESHES = new WeakMap<object, SelectionRefresh>();
export function selectionRefreshFor(endpoint: object) {
  let refresh = REFRESHES.get(endpoint);
  if (!refresh) REFRESHES.set(endpoint, (refresh = createSelectionRefresh()));
  return refresh;
}
export async function closeSelectionRefresh(endpoint: object) {
  await REFRESHES.get(endpoint)?.close();
}

export function refreshWork(
  seller: StaticControlSeller,
  dependencies: VerifiedSelectionDependencies,
): RefreshWork {
  const now = dependencies.now ?? Date.now;
  const { snapshots, refreshIdentity } = dependencies;
  return {
    async snapshot(signal, released) {
      if (
        !snapshots ||
        snapshots.retiring(seller.nodeId) ||
        !snapshots.due(seller, now())
      )
        return true;
      const client = await connectBefore(
        dependencies.connect(seller),
        signal,
        [],
      );
      let snapshot: Awaited<ReturnType<typeof verifiedSnapshot>>;
      try {
        snapshot = await verifiedSnapshot(client, seller, now, signal);
      } finally {
        void client.close().catch(() => undefined);
        released();
      }
      const { known, signed } = snapshot;
      if (
        dependencies.observeVerified &&
        !(await dependencies.observeVerified(known))
      ) {
        snapshots.drop(seller.nodeId);
        return false;
      }
      snapshots.set(seller, known, signed);
      return true;
    },
    ...(refreshIdentity
      ? { identity: (signal) => refreshIdentity(seller, signal) }
      : {}),
  };
}
