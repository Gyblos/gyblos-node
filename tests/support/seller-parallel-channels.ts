import type { TestContext } from 'node:test';

import { createBuyerSessionManager } from '@gyblos/node/buyer-session';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import { openBatchBuyerBackend } from '@gyblos/payments-upto/batch-session';
import {
  BATCH_CHANNEL,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import type { EngineInput } from '@gyblos/protocol/engine';

import { batchDeferred } from './batch-deferred';
import { batchOfferFixture } from './batch-iroh-offer';
import { batchLoopback } from './batch-loopback';
import { sellerRegistryRig } from './seller-session-registry';

function promptOf(input: EngineInput) {
  return JSON.stringify(input.messages ?? input.prompt);
}

export async function parallelChannels(
  t: TestContext,
  { buyers = 2, maxOperations = 4 } = {},
) {
  const held = new Map<
    string,
    {
      entered: ReturnType<typeof batchDeferred<void>>;
      release: ReturnType<typeof batchDeferred<void>>;
    }
  >();
  t.after(() => {
    for (const gate of held.values()) gate.release.resolve();
  });
  t.mock.method(Date, 'now', () => 1_800_000_000_000);
  t.mock.method(globalThis, 'fetch', () =>
    Promise.reject(new Error('External RPC forbidden')),
  );
  const rig = await sellerRegistryRig(buyers, {
    depositAtomic: '10000',
    buyerCount: buyers,
  });
  t.after(rig.dispose);
  const registry = await rig.open();
  t.after(registry.dispose);
  const rows = rig.buyers;
  const terms = rows[0]!.terms;
  const offers = await Promise.all(
    rows.map((row) => batchOfferFixture(row.terms, rig.vm.seller, rig.now)),
  );
  offers[0]!.generate(async (input) => {
    const prompt = promptOf(input);
    for (const [text, gate] of held)
      if (prompt.includes(text)) {
        gate.entered.resolve();
        await gate.release.promise;
        return answer(text);
      }
    return answer('ok!');
  });
  const seller = await startSellerSessionHost({
    registry,
    description: terms,
    owner: terms.owner,
    nodeId: terms.sellerNodeId,
    now: rig.now,
    maxOperations,
    offers: () => [offers[0]!.live],
  });
  t.after(seller.close);
  const managers: ReturnType<typeof createBuyerSessionManager>[] = [];
  for (const [index, row] of rows.entries()) {
    await row.buyer.dispose();
    const wire = await batchLoopback(seller.service, row.terms);
    t.after(wire.close);
    const backend = openBatchBuyerBackend({
      ...rig.options,
      paths: row.paths,
      payer: row.payer,
    });
    const manager = createBuyerSessionManager({
      endpoint: wire.endpoint,
      destination: () => wire.destination,
      policy: {
        depositAtomic: '10000',
        lifetimeMs: 3_600_000,
        withdrawDelaySeconds: 900,
      },
      backend: async () => backend,
      inspect: backend.inspect,
      meter: offers[index]!.meter,
      now: rig.now,
      unresolved: async () => false,
      verify: async () => {},
    });
    t.after(manager.close);
    managers.push(manager);
  }
  const signal = new AbortController().signal;
  const ask = async (buyer: number, sequence: number, content: string) =>
    managers[buyer]!.execute(
      await offers[buyer]!.quote(sequence),
      {
        ...offers[buyer]!.input,
        messages: [{ role: FREE_CHAT_ROLES.USER, content }],
      },
      signal,
    );
  return {
    rig,
    registry,
    seller,
    offers,
    ask,
    terms: (buyer: number) => rows[buyer]!.terms,
    hold(text: string) {
      const gate = {
        entered: batchDeferred<void>(),
        release: batchDeferred<void>(),
      };
      held.set(text, gate);
      return {
        entered: gate.entered.promise,
        release: () => gate.release.resolve(),
      };
    },
    async saved(buyer: number) {
      const stored = await registry
        .backend(rows[buyer]!.terms.buyerNodeId)
        .inspect();
      if (!stored) throw new Error('Synthetic channel is missing');
      return stored.snapshot;
    },
    exchange: (
      buyer: number,
      request: Omit<
        Parameters<typeof parseBatchChannelRequest>[0] & object,
        'version'
      >,
    ) =>
      seller.service.exchange(
        parseBatchChannelRequest({
          version: BATCH_CHANNEL.version,
          requestId: 'fe'.repeat(16),
          ...request,
        }),
        rows[buyer]!.terms.buyerNodeId,
        signal,
      ),
  };
}

function answer(text: string) {
  return {
    text,
    finishReason: ENGINE_DONE_REASONS.STOP,
    usage: {
      inputTokens: 2,
      outputTokens: text.length,
      totalDurationNs: 0,
      loadDurationNs: 0,
      inputDurationNs: 0,
      outputDurationNs: 0,
    },
  };
}
