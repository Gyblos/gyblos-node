import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { DEVNET, DEVNET_USDC } from '@gyblos/config/network';
import { channelPreparationTrigger } from '@gyblos/desktop/channel-preparation';
import { fundingHandlers } from '@gyblos/desktop/funding-handlers';
import { BUYER_API, parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { MODEL_IDS } from '@gyblos/protocol/constants';

const DELAY_MS = 40;

void test('a paid selection prepares one channel, and only the last one, once the selection settles', async () => {
  const prepared: string[] = [];
  const trigger = channelPreparationTrigger({
    delayMs: DELAY_MS,
    prepare: (offerId) => {
      prepared.push(offerId);
    },
  });
  trigger.select('offer-a');
  trigger.select('offer-b');
  trigger.select('offer-c');
  assert.deepEqual(prepared, []);
  await delay(DELAY_MS * 3);
  assert.deepEqual(prepared, ['offer-c']);
  trigger.dispose();
});

void test('a free model cancels a pending paid selection and prepares nothing', async () => {
  const prepared: string[] = [];
  const trigger = channelPreparationTrigger({
    delayMs: DELAY_MS,
    prepare: (offerId) => {
      prepared.push(offerId);
    },
  });
  trigger.select('offer-a');
  trigger.select(undefined);
  await delay(DELAY_MS * 3);
  assert.deepEqual(prepared, []);
  trigger.dispose();
});

void test('a free model on its own prepares nothing', async () => {
  const prepared: string[] = [];
  const trigger = channelPreparationTrigger({
    delayMs: DELAY_MS,
    prepare: (offerId) => {
      prepared.push(offerId);
    },
  });
  trigger.select(undefined);
  await delay(DELAY_MS * 3);
  assert.deepEqual(prepared, []);
  trigger.dispose();
});

void test('the prepare handler prepares only the offer the accepted buyer chose', async () => {
  let accepted = true;
  const offerId = '56'.repeat(32);
  const resolved: string[] = [];
  const prepared: string[] = [];
  const seller = parseBuyerSellerChoice(
    {
      owner: '11111111111111111111111111111111',
      nodeId: 'b'.repeat(64),
      modelId: MODEL_IDS.QWEN3_0_6B,
      variant: null,
      quantization: null,
      contextTokens: 128,
      expiresAt: Date.now() + 60_000,
      inputAtomicPerMtok: '1',
      outputAtomicPerMtok: '1',
    },
    Date.now(),
  );
  const service = fundingHandlers({
    accepts: () => accepted,
    fundable: async () => true,
    policy: () => ({
      version: BUYER_API.VERSION,
      policyId: 'a',
      network: DEVNET,
      payer: '11111111111111111111111111111111',
      mint: DEVNET_USDC,
      model: 'qwen',
      maxTokens: 256,
      maxAtomic: '0',
    }),
    rpcUrl: async () => 'https://example.invalid',
    balance: async () => '0',
    resolveOffer: async (id) => {
      resolved.push(id);
      return id === offerId ? seller : undefined;
    },
    remaining: async () => ({ blocker: null, channelRemainingAtomic: null }),
    copy: () => undefined,
    open: async () => undefined,
    prepare: async (choice) => {
      prepared.push(choice.nodeId);
      return true;
    },
  });
  const event = { sender: {}, senderFrame: {} };
  assert.equal(await service.prepare(event, [offerId]), true);
  assert.deepEqual(resolved, [offerId]);
  assert.deepEqual(prepared, [seller.nodeId]);
  assert.equal(await service.prepare(event, []), false);
  assert.equal(await service.prepare(event, ['56'.repeat(32), 'extra']), false);
  assert.equal(await service.prepare(event, ['zz']), false);
  assert.equal(await service.prepare(event, ['57'.repeat(32)]), false);
  accepted = false;
  assert.equal(await service.prepare(event, [offerId]), false);
  assert.deepEqual(prepared, [seller.nodeId]);
});
