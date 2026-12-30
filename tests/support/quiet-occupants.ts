import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import type { BatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  SESSION_STATES,
  type SessionState,
} from '@gyblos/protocol/payment-session';

import { batchOfferFixture } from './batch-iroh-offer';
import { sessionRig } from './batch-session';

export interface Occupant {
  quietMs: number;
  signedAtomic?: string;
  pending?: boolean;
  state?: SessionState;
}

const NEWCOMER = 'ee'.repeat(32);
const nodeId = (index: number) => (index + 1).toString(16).padStart(64, '0');

export async function quietOccupants(
  t: TestContext,
  occupants: readonly Occupant[],
  maxSessions = occupants.length,
) {
  const rig = await sessionRig({ depositAtomic: '10000' });
  t.after(rig.dispose);
  const startedAt = rig.now();
  const closed: number[] = [];
  let closing: (index: number) => Promise<void> = async () => {};
  let locked: typeof closing = async () => {};
  let afterRead: () => Promise<void> = async () => {};
  const rows = occupants.map((occupant, index) => ({
    terms: { ...rig.terms, buyerNodeId: nodeId(index) },
    lastActivity: startedAt - occupant.quietMs,
    pending: occupant.pending ?? false,
    recoverable: false,
    snapshot: {
      channelId: `channel-${index}`,
      state: occupant.state ?? SESSION_STATES.OPEN,
      expiresAt: rig.terms.expiresAt,
      cumulativeAtomic: occupant.signedAtomic ?? '0',
      reservedAtomic: '0',
    },
  }));
  const live = () =>
    rows.filter((row) => row.snapshot.state !== SESSION_STATES.CLOSED);
  const entries = () =>
    rows.map((stored) => ({
      buyerNodeId: stored.terms.buyerNodeId,
      stored: structuredClone(stored),
    }));
  const session = (index: number) => ({
    ...rig.seller(),
    snapshot: () => ({ ...rows[index]!.snapshot }),
    dispose: async () => {},
    closeQuiet: async (starting: () => boolean) => {
      await locked(index);
      if (!starting()) return;
      closed.push(index);
      await closing(index);
      rows[index]!.snapshot.state = SESSION_STATES.CLOSED;
    },
  });
  const registry: BatchSellerRegistry = {
    list: async () => entries(),
    permits: async (peer, retained) => {
      const read = entries();
      const allowed =
        live().some((row) => row.terms.buyerNodeId === peer) ||
        live().length < maxSessions;
      await afterRead();
      retained?.(read);
      return allowed;
    },
    backend: (peer) => {
      const index = rows.findIndex((row) => row.terms.buyerNodeId === peer);
      return {
        inspect: async () => structuredClone(rows[index]),
        create: async () => session(index),
      };
    },
    async dispose() {},
  };
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const host = await startSellerSessionHost({
    registry,
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: rig.terms.sellerNodeId,
    now: rig.now,
    offers: () => [offers.live],
  });
  t.after(host.close);
  const asks = async (buyerNodeId: string) => {
    const terms = {
      ...rig.terms,
      buyerNodeId,
      expiresAt: rig.now() + 3_600_000,
    };
    const own = await batchOfferFixture(terms, rig.owner, rig.now);
    return host.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: '12'.repeat(16),
        method: BATCH_METHODS.PREPARE,
        params: { terms, quote: await own.quote(1) },
      }),
      buyerNodeId,
      new AbortController().signal,
    );
  };
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  return {
    host,
    rig,
    closed,
    occupant: nodeId,
    advance: (milliseconds: number) => rig.time(rig.now() + milliseconds),
    whileClosing: (step: typeof closing) => {
      closing = step;
    },
    whileLocked: (step: typeof locked) => {
      locked = step;
    },
    onceRead: (step: typeof afterRead) => {
      afterRead = async () => {
        afterRead = async () => {};
        await step();
      };
    },
    leaves: (index: number) => {
      rows[index]!.snapshot.state = SESSION_STATES.CLOSED;
    },
    refill: (index: number, quietMs: number) => {
      Object.assign(rows[index]!, { lastActivity: rig.now() - quietMs });
      Object.assign(rows[index]!.snapshot, {
        channelId: `${rows[index]!.snapshot.channelId}+`,
        state: SESSION_STATES.OPEN,
      });
    },
    async newcomer(peer = NEWCOMER) {
      const reply = await asks(peer).then(
        () => true,
        (error: unknown) => {
          assert.ok(error instanceof Error && 'code' in error);
          assert.equal(error.code, SESSION_CODES.BUSY);
          return false;
        },
      );
      await settle();
      return reply;
    },
  };
}
