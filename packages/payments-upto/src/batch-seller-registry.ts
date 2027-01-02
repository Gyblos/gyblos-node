// Owns bounded durable seller admission; each authenticated buyer retains its own financial journal.
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  batchSellerBuyerPaths,
  type BatchSellerPaths,
} from '@gyblos/config/home-payments';
import { controlHex } from '@gyblos/protocol/control-validation';
import {
  PaymentSessionError,
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

import type { OpeningsInProgress } from './batch-opening-funds';
import {
  highestVoucher,
  requireUnclaimed,
  sharedChannels,
} from './batch-seller-channels';
import {
  discardSellerRecord,
  openSellerRegistryStore,
  sellerRegistryPaths,
} from './batch-seller-store';
import { openBatchSellerBackend } from './batch-session-backend';
import { emptyPreparation } from './batch-session-opening-release';
import {
  batchSessionHoldsNothing,
  batchSessionTerminal,
  batchSessionUnindexed,
  readBatchRecord,
  type BatchStoredSession,
} from './batch-session-state';
import { serial } from './batch-session-store';
import type { BatchSellerBackend, SellerChannels } from './batch-session-types';
import { BATCH_SELLER_REGISTRY } from './constants';

export interface BatchSellerRegistryEntry {
  buyerNodeId: string;
  stored: BatchStoredSession;
}
export interface BatchSellerRegistry {
  list(): Promise<BatchSellerRegistryEntry[]>;
  permits(
    buyerNodeId: string,
    retained?: (entries: readonly BatchSellerRegistryEntry[]) => void,
  ): Promise<boolean>;
  backend(buyerNodeId: string): BatchSellerBackend;
  // Financial handles are owned and disposed by the host; this drains admission and releases its lock.
  dispose(): Promise<void>;
}
interface Options extends Omit<
  Parameters<typeof openBatchSellerBackend>[0],
  'paths' | 'channels'
> {
  paths: BatchSellerPaths;
  maxSessions: number;
}
interface State {
  options: Options;
  openings: OpeningsInProgress;
  store: Awaited<ReturnType<typeof openSellerRegistryStore>>;
  exclusive: ReturnType<typeof serial>;
  closing: boolean;
  shared: ReturnType<typeof sharedChannels> & { complete: boolean };
}
async function readRecords(
  store: State['store'],
  paths: BatchSellerPaths,
  peer?: string,
) {
  const records = [];
  let complete = true;
  for (const row of store.read().entries) {
    if (row.buyerNodeId === peer) continue;
    try {
      const record = await readBatchRecord(sellerRegistryPaths(paths, row));
      if (record) records.push(record);
    } catch {
      complete = false;
    }
  }
  return { records, complete };
}
function channelsOf(state: State, peer: string): SellerChannels {
  const others = () => readRecords(state.store, state.options.paths, peer);
  return {
    claim: (channelId, write) =>
      run(state, async () => {
        const { records, complete } = await others();
        if (
          !complete ||
          !state.store.read().entries.some((row) => row.buyerNodeId === peer)
        )
          sessionFail(SESSION_CODES.UNAVAILABLE);
        requireUnclaimed(records, channelId);
        await write();
      }),
    signed: async (channelId) =>
      state.shared.complete && !state.shared.named.has(channelId)
        ? undefined
        : highestVoucher(
            (await others()).records.map(({ voucher }) => voucher),
            channelId,
          ),
    contested: (channelId) => state.shared.active.has(channelId),
  };
}
const lapsed = ({ options }: State, { empty, terms }: BatchStoredSession) =>
  empty === true && (options.now ?? Date.now)() >= terms.expiresAt;
async function removeRows(store: State['store'], peers: ReadonlySet<string>) {
  await store.update((record) => {
    record.entries = record.entries.filter(
      (row) => !peers.has(row.buyerNodeId),
    );
  });
}
async function giveBack(
  store: State['store'],
  paths: BatchSellerPaths,
  peer: string,
) {
  const row = store.read().entries.find((entry) => entry.buyerNodeId === peer);
  const legacy = row?.legacy ?? store.legacyPeer === peer;
  const own = sellerRegistryPaths(paths, { buyerNodeId: peer, legacy });
  const record = await readBatchRecord(own);
  if (record ? !emptyPreparation(record) : !row?.prepared) return;
  if (record && record.terms.buyerNodeId !== peer) return;
  if (row) await removeRows(store, new Set([peer]));
  if (!legacy && !record?.history) await discardSellerRecord(own);
}
async function rows(state: State): Promise<BatchSellerRegistryEntry[]> {
  const entries = [];
  const archived = new Set<string>();
  for (const row of state.store.read().entries) {
    if (row.prepared !== null) return sessionFail(SESSION_CODES.UNAVAILABLE);
    const backend = openBatchSellerBackend({
      ...state.options,
      paths: sellerRegistryPaths(state.options.paths, row),
    });
    const stored = await backend.inspect();
    if (!stored || stored.terms.buyerNodeId !== row.buyerNodeId)
      return sessionFail(SESSION_CODES.UNVERIFIED);
    // A released never-funded session holds no evidence or slot: like a closed one, it leaves the index
    // and its buyer comes back through create or renew, which check capacity again.
    if (batchSessionUnindexed(stored) || lapsed(state, stored))
      archived.add(row.buyerNodeId);
    else entries.push({ buyerNodeId: row.buyerNodeId, stored });
  }
  // Archive in place: remove only the index reference, never move or rewrite financial evidence.
  if (archived.size) await removeRows(state.store, archived);
  return entries;
}
async function permits(
  state: State,
  peer: string,
  retained?: (entries: readonly BatchSellerRegistryEntry[]) => void,
) {
  const entries = await rows(state);
  retained?.(entries);
  if (
    entries.some(
      (row) => row.buyerNodeId === peer && !batchSessionTerminal(row.stored),
    )
  )
    return true;
  return (
    entries.filter((row) => !batchSessionTerminal(row.stored)).length <
    state.options.maxSessions
  );
}
function run<T>(state: State, operation: () => Promise<T>): Promise<T> {
  return state.exclusive(() => {
    if (state.closing) return sessionFail(SESSION_CODES.UNAVAILABLE);
    return operation();
  });
}
async function create(
  state: State,
  peer: string,
  base: BatchSellerBackend,
  terms: PaymentSessionTerms,
  payload?: string,
  blockWindow?: number,
) {
  if (terms.buyerNodeId !== peer) return sessionFail(SESSION_CODES.BINDING);
  const found = state.store
    .read()
    .entries.find((row) => row.buyerNodeId === peer);
  if (found) {
    if (found.prepared !== null) return sessionFail(SESSION_CODES.UNAVAILABLE);
    return base.create(terms, payload, blockWindow);
  }
  const old = await base.inspect();
  if (old?.archivedProof) return base.create(terms, payload, blockWindow);
  if (!(await permits(state, peer))) return sessionFail(SESSION_CODES.BUSY);
  if (state.store.read().entries.length >= BATCH_SELLER_REGISTRY.maxBuyers)
    return sessionFail(SESSION_CODES.LIMIT);
  if (old && !batchSessionHoldsNothing(old))
    return sessionFail(SESSION_CODES.UNVERIFIED);
  // The backend verifies the signed native opening before a new row is published; create never submits.
  const financial = await base.create(terms, payload, blockWindow);
  try {
    if (state.closing) return sessionFail(SESSION_CODES.UNAVAILABLE);
    const row = {
      buyerNodeId: peer,
      legacy: state.store.legacyPeer === peer,
      prepared: old ? null : terms,
      ...(!old && blockWindow !== undefined && { preparedWindow: blockWindow }),
    };
    await state.store.update((record) => {
      record.entries.push(row);
    });
    await state.store.prepare(row);
    if (state.closing) return sessionFail(SESSION_CODES.UNAVAILABLE);
    return financial;
  } catch (error) {
    await financial.dispose();
    throw error;
  }
}
function pathsOf(state: State, buyerNodeId: string) {
  const found = state.store
    .read()
    .entries.find((row) => row.buyerNodeId === buyerNodeId);
  return found
    ? sellerRegistryPaths(state.options.paths, found)
    : state.store.legacyPeer === buyerNodeId
      ? state.options.paths.legacy
      : batchSellerBuyerPaths(state.options.paths, buyerNodeId);
}
function backend(state: State, peer: string): BatchSellerBackend {
  const buyerNodeId = controlHex(peer);
  const base = openBatchSellerBackend({
    ...state.options,
    openingsInProgress: state.openings,
    paths: pathsOf(state, buyerNodeId),
    channels: channelsOf(state, buyerNodeId),
  });
  const release = () =>
    run(state, () =>
      giveBack(state.store, state.options.paths, buyerNodeId),
    ).catch(() => undefined);
  const releasing = async (error: unknown) => {
    await release();
    throw error;
  };
  return {
    inspect: () =>
      run(state, async () => {
        const stored = await base.inspect();
        const known = state.store
          .read()
          .entries.some((row) => row.buyerNodeId === buyerNodeId);
        if (
          stored &&
          ((!known && !batchSessionHoldsNothing(stored)) ||
            stored.terms.buyerNodeId !== buyerNodeId)
        )
          return sessionFail(SESSION_CODES.UNVERIFIED);
        if (known && !stored) return sessionFail(SESSION_CODES.UNVERIFIED);
        return stored;
      }),
    async create(terms, payload, blockWindow) {
      const session = await run(state, () =>
        create(state, buyerNodeId, base, terms, payload, blockWindow),
      ).catch(releasing);
      return {
        ...session,
        dispose: () => session.dispose().finally(release),
      };
    },
    renew: (expected, terms, payload, blockWindow) =>
      run(state, async () => {
        if (terms.buyerNodeId !== buyerNodeId)
          return sessionFail(SESSION_CODES.BINDING);
        if (!(await permits(state, buyerNodeId)))
          return sessionFail(SESSION_CODES.BUSY);
        if (
          !state.store
            .read()
            .entries.some((row) => row.buyerNodeId === buyerNodeId)
        ) {
          const stored = await base.inspect();
          if (!stored && expected === '') return;
          if (!batchSessionHoldsNothing(stored))
            return sessionFail(SESSION_CODES.UNVERIFIED);
          if (
            state.store.read().entries.length >= BATCH_SELLER_REGISTRY.maxBuyers
          )
            return sessionFail(SESSION_CODES.LIMIT);
          await state.store.update((record) => {
            record.entries.push({
              buyerNodeId,
              legacy: state.store.legacyPeer === buyerNodeId,
              prepared: null,
            });
          });
        }
        if (!base.renew) return sessionFail(SESSION_CODES.UNAVAILABLE);
        await base.renew(expected, terms, payload, blockWindow);
      }).catch(releasing),
  };
}
export async function openBatchSellerRegistry(
  options: Options,
): Promise<BatchSellerRegistry> {
  if (
    !Number.isSafeInteger(options.maxSessions) ||
    options.maxSessions < 1 ||
    options.maxSessions > BATCH_SESSION_DEFAULTS.maxSessions
  )
    return sessionFail(SESSION_CODES.LIMIT);
  const store = await openSellerRegistryStore(
    options.paths,
    options.now ?? Date.now,
  ).catch((error: unknown) => {
    if (error instanceof PaymentSessionError) throw error;
    return sessionFail(SESSION_CODES.UNAVAILABLE);
  });
  for (const { buyerNodeId } of store.read().entries)
    await giveBack(store, options.paths, buyerNodeId).catch(() => undefined);
  const { records, complete } = await readRecords(store, options.paths).catch(
    async (error: unknown) => {
      await store.dispose();
      throw error;
    },
  );
  const state: State = {
    shared: { ...sharedChannels(records), complete },
    openings: { count: 0 },
    options,
    store,
    exclusive: serial(),
    closing: false,
  };
  let disposing: Promise<void> | undefined;
  return {
    list: () => run(state, () => rows(state)),
    permits: (peer, retained) =>
      run(state, () => permits(state, controlHex(peer), retained)),
    backend: (peer) => backend(state, peer),
    dispose() {
      state.closing = true;
      return (disposing ??= state.exclusive(() => store.dispose()));
    },
  };
}
