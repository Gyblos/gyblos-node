import { BUYER_SELECTION } from './constants';
import type { VerifiedSelectionDependencies } from './selection';
import type { StaticControlSeller } from './selection-config';
import { BUYER_SELECTION_REFRESH } from './selection-refresh-constants';
import { connectBefore, verifiedSnapshot } from './selection-snapshots';

export interface RefreshWork {
  snapshot: (signal: AbortSignal) => Promise<boolean>;
  identity?: (signal: AbortSignal) => Promise<boolean>;
}
export interface SelectionRefresh {
  begin(): Promise<() => void>;
  used(seller: StaticControlSeller, work: RefreshWork): void;
  tick(): Promise<void>;
  close(): Promise<void>;
}

export function createSelectionRefresh(
  now: () => number = Date.now,
): SelectionRefresh {
  const sellers = new Map<string, { usedAt: number; work: RefreshWork }>();
  const closing = new AbortController();
  let selecting = 0;
  let yielding = new AbortController();
  let reading: Promise<boolean> | undefined;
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
    reading = step(work.snapshot, closing.signal, signal).then(
      (ok) => ok || signal.aborted,
      () => signal.aborted,
    );
    try {
      return await reading;
    } finally {
      reading = undefined;
    }
  }
  const tick = () =>
    (running ??= run().finally(() => {
      running = undefined;
    }));
  return {
    async begin() {
      selecting++;
      yielding.abort();
      yielding = new AbortController();
      await reading;
      let finished = false;
      return () => {
        if (!finished) selecting--;
        finished = true;
      };
    },
    used(seller, work) {
      if (closing.signal.aborted) return;
      sellers.delete(seller.nodeId);
      sellers.set(seller.nodeId, { usedAt: now(), work });
      for (const nodeId of sellers.keys()) {
        if (sellers.size <= BUYER_SELECTION_REFRESH.sellers) break;
        sellers.delete(nodeId);
      }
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
    async snapshot(signal) {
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
      try {
        const { known, signed } = await verifiedSnapshot(
          client,
          seller,
          now,
          signal,
        );
        if (
          dependencies.observeVerified &&
          !(await dependencies.observeVerified(known))
        ) {
          snapshots.drop(seller.nodeId);
          return false;
        }
        snapshots.set(seller, known, signed);
        return true;
      } finally {
        void client.close().catch(() => undefined);
      }
    },
    ...(refreshIdentity
      ? { identity: (signal) => refreshIdentity(seller, signal) }
      : {}),
  };
}
