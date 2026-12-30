import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';

import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { openBatchSellerRegistry } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { batchOfferFixture } from './batch-iroh-offer';
import { sellerRegistryRig } from './seller-session-registry';
import { chargeQuestion } from './shared-channel';
import { within } from './test-deadline';

const MINUTE_MS = 60_000;
const ADMISSION_MS = 15_000;
export const PLACE_DEPOSIT = 10_000n;

type RegistryOptions = Parameters<typeof openBatchSellerRegistry>[0];

export async function idlePlaces(
  t: TestContext,
  places: number,
  newcomers: number,
) {
  let now = 1_800_000_000_000;
  t.mock.method(Date, 'now', () => now);
  const rig = await sellerRegistryRig(places, {
    depositAtomic: String(PLACE_DEPOSIT),
    buyerCount: places + newcomers,
    now: () => now,
  });
  t.after(rig.dispose);
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const { vm } = rig;
  let beforeSend = async () => {};
  const options: RegistryOptions = {
    ...rig.options,
    signer: {
      ...vm.signer,
      sendTransaction: async (...args) => {
        await beforeSend();
        return vm.signer.sendTransaction(...args);
      },
    },
  };
  const advance = (minutes: number) => {
    now += minutes * MINUTE_MS;
    vm.time(Math.floor(now / 1000));
  };
  const registry = await openBatchSellerRegistry(options);
  t.after(() => registry.dispose());
  const occupy = async (index: number, charged?: string) => {
    const row = rig.buyers[index]!;
    const session = await registry
      .backend(row.terms.buyerNodeId)
      .create(row.terms, row.payload);
    await session.open(row.payload);
    if (charged) await chargeQuestion(session, row, charged);
    return session;
  };
  const offers = await batchOfferFixture(
    rig.buyers[0]!.terms,
    vm.seller,
    rig.now,
  );
  const start = async () => {
    const host = await startSellerSessionHost({
      registry,
      description: rig.buyers[0]!.terms,
      owner: rig.buyers[0]!.terms.owner,
      nodeId: rig.buyers[0]!.terms.sellerNodeId,
      now: rig.now,
      offers: () => [offers.live],
    });
    t.after(host.close);
    return host;
  };
  const prepare = async (
    host: Awaited<ReturnType<typeof start>>,
    index: number,
  ) => {
    const { terms } = rig.buyers[index]!;
    const own = await batchOfferFixture(terms, vm.seller, rig.now);
    return host.service.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: 'aa'.repeat(16),
        method: BATCH_METHODS.PREPARE,
        params: { quote: await own.quote(1), terms },
      }),
      terms.buyerNodeId,
      new AbortController().signal,
    );
  };
  const states = async () => {
    const stored = new Map(
      (await registry.list()).map((row) => [row.buyerNodeId, row.stored]),
    );
    return rig.buyers.map(
      ({ terms }) =>
        stored.get(terms.buyerNodeId)?.snapshot.state ?? SESSION_STATES.CLOSED,
    );
  };
  return {
    rig,
    registry,
    offers,
    advance,
    occupy,
    start,
    prepare,
    states,
    whileSending: (step: () => Promise<void>) => {
      beforeSend = step;
    },
    refusedAsFull: async (
      host: Awaited<ReturnType<typeof start>>,
      index: number,
    ) =>
      assert.rejects(prepare(host, index), {
        code: SESSION_CODES.BUSY,
      }),
    async admitted(host: Awaited<ReturnType<typeof start>>, index: number) {
      let waiting = true;
      const polls = async () => {
        while (waiting) {
          const reply = await prepare(host, index).catch(() => undefined);
          if (reply) return reply;
          await pause(50);
        }
        return undefined;
      };
      try {
        return await within(polls(), ADMISSION_MS);
      } finally {
        waiting = false;
      }
    },
  };
}
