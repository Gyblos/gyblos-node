import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';

import { chargeV2 } from '@gyblos/core/pricing-v2';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  buildBatchExecutionRequest,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { ENGINE_DONE_REASONS } from '@gyblos/protocol/constants';
import type { FreeExecutionBuildInput } from '@gyblos/protocol/free-execution';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  sessionBlockDigest,
  sessionBlockRequestDigest,
  type SessionBlockIntent,
  type SessionCheckpoint,
} from '@gyblos/protocol/session-blocks';
import {
  createBatchChannelClient,
  type BatchBlockClient,
} from '@gyblos/transport-iroh/batch-client';

import { batchOfferFixture } from './batch-iroh-offer';
import { batchLoopback } from './batch-loopback';
import { sessionRig } from './batch-session';

export async function blockTransportFixture(
  t: TestContext,
  count = 2,
  input: FreeExecutionBuildInput | undefined = undefined,
) {
  const f = await sessionRig();
  t.after(f.dispose);
  await f.open();
  const offers = await batchOfferFixture(f.terms, f.owner, f.now);
  const quote = await offers.quote(1);
  const execution = buildBatchExecutionRequest(
    f.buyer.snapshot().channelId,
    quote,
    input ?? offers.input,
  );
  const pending = {
    requestId: execution.requestId,
    requestDigest: await sessionBlockRequestDigest(execution),
    maxAtomic: quote.offer.maxAtomic,
  };
  await f.buyer.beginBlocks(pending);
  const prepared: SessionBlockIntent[] = [];
  let calls = 0;
  let mutate = (value: SessionCheckpoint) => value;
  let forge = (value: SessionCheckpoint) => value;
  let accepted = async (_intent: SessionBlockIntent) => {};
  const wire = await batchLoopback(
    {
      async exchange(request, peer, _signal, _onDelta, blocks) {
        assert.equal(request.method, BATCH_METHODS.EXECUTE);
        assert.ok(blocks);
        calls++;
        await f.seller().reserveBlocks(pending, peer);
        let last: SessionCheckpoint | undefined;
        try {
          for (let index = 0; index < count; index++) {
            const terminal = index === count - 1;
            const usage = { inputTokens: 2, outputTokens: terminal ? 3 : 1 };
            const amount = String(
              chargeV2(
                { input: 2, output: usage.outputTokens },
                quote.offer.prices,
              ),
            );
            const checkpoint: SessionCheckpoint = forge({
              version: SESSION_BLOCKS.version,
              channelId: execution.channelId,
              requestId: pending.requestId,
              requestDigest: pending.requestDigest,
              index,
              kind: SESSION_BLOCK_KINDS.CHECKPOINT,
              text: terminal ? (count === 1 ? 'x' : 'b') : 'a ',
              usage,
              bill: {
                ...pending,
                chargedAtomic: amount,
                cumulativeAtomic: amount,
              },
              terminal: terminal
                ? {
                    text: count === 1 ? 'x' : 'a b',
                    usage,
                    finishReason: ENGINE_DONE_REASONS.STOP,
                  }
                : null,
              salt: terminal ? 'cd'.repeat(32) : null,
            });
            const intent = {
              index,
              digest: await sessionBlockDigest(checkpoint),
              usage: checkpoint.usage,
              bill: checkpoint.bill,
              terminal,
            };
            await f.seller().checkpoint(intent);
            prepared.push(intent);
            await blocks(mutate(checkpoint), async (voucher) => {
              await f.seller().acceptBlock(intent, voucher, peer);
              await accepted(intent);
            });
            last = checkpoint;
          }
          assert.ok(last?.terminal);
          return { value: last.terminal, bill: last.bill };
        } finally {
          await f.seller().releaseBlocks(pending.requestId);
        }
      },
    },
    f.terms,
    true,
  );
  t.after(wire.close);
  const client = createBatchChannelClient(
    wire.endpoint,
    wire.destination,
    f.terms.sellerNodeId,
    { blocks: true, now: f.now },
  );
  t.after(async () => {
    await client.close();
    await client.settled();
  });
  let approve = async (_intent: SessionBlockIntent) => {};
  const events: string[] = [];
  const charge = (output: number) =>
    String(chargeV2({ input: 2, output }, quote.offer.prices));
  const blockClient: BatchBlockClient = {
    verification: {
      binding: { channelId: execution.channelId, ...pending },
      request: pending,
      baseAtomic: '0',
      depositAtomic: f.terms.depositAtomic,
      maxTokens: 10,
      blockTargetTokens: 4,
      verify: async (text, terminal) => {
        events.push(`verify:${terminal ? 'final' : text}`);
        const outputTokens = terminal ? text.length : text.length - 1;
        return {
          inputTokens: 2,
          outputTokens,
          chargedAtomic: charge(outputTokens),
        };
      },
      claim: async (usage) => {
        events.push(`claim:${usage.outputTokens}`);
        return {
          inputTokens: 2,
          outputTokens: usage.outputTokens,
          chargedAtomic: charge(usage.outputTokens),
        };
      },
    },
    approve: async (intent, check) => {
      events.push(`approve:${intent.index}`);
      await approve(intent);
      return f.buyer.approveBlock(intent, intent.bill.chargedAtomic, check);
    },
    acknowledge: (intent) => f.buyer.acknowledgeBlock(intent),
  };
  const request: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: '44'.repeat(16),
    method: BATCH_METHODS.EXECUTE,
    params: execution,
  };
  return {
    f,
    events,
    charge,
    prepared,
    blockClient,
    client,
    mutate: (next: typeof mutate) => {
      mutate = next;
    },
    forge: (next: typeof forge) => {
      forge = next;
    },
    accepted: (next: typeof accepted) => {
      accepted = next;
    },
    reset: wire.reset,
    calls: () => calls,
    approve: (next: typeof approve) => {
      approve = next;
    },
    execute: (
      signal?: AbortSignal,
      onDelta?: (text: string) => Promise<void>,
    ) =>
      client.exchange(
        request,
        signal,
        async (text) => {
          events.push(`delta:${text}`);
          await onDelta?.(text);
        },
        blockClient,
      ),
  };
}
