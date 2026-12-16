import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { DEVNET, DEVNET_USDC } from '@gyblos/config';
import { announcedModels } from '@gyblos/desktop/announced-models';
import {
  projectChatArchive,
  restoreChatArchive,
} from '@gyblos/desktop/chat-archive-model';
import { ChatController } from '@gyblos/desktop/chat-controller';
import { offerRequest } from '@gyblos/desktop/chat-send';
import { DEMO_AUTH } from '@gyblos/desktop/demo-account';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import { devnetAnnouncements, devnetClient } from './support/desktop-network';
import { budget, policy } from './support/desktop-paid-chat';
import {
  DISCOVERY_NOW,
  discoverySeller,
  jsonResponse,
  sellersBody,
} from './support/discovery-fixture';

const LOW = { inputAtomicPerMtok: '52000', outputAtomicPerMtok: '208000' };
const HIGH = { inputAtomicPerMtok: '90000', outputAtomicPerMtok: '208000' };

async function listing(
  source: Awaited<ReturnType<typeof discoverySeller>>,
  prices: typeof LOW,
) {
  const catalog = {
    ...source.catalog,
    models: source.catalog.models.map((model) => ({
      ...model,
      pricing: {
        ...model.pricing,
        network: DEVNET,
        asset: DEVNET_USDC,
        ...prices,
      },
    })),
  };
  return {
    catalog: await signPublicV2(catalog, source.signer),
    presence: await source.presenceFor(catalog),
  };
}

function snapshotOf(signed: Awaited<ReturnType<typeof listing>>) {
  return devnetAnnouncements(
    async () => jsonResponse(200, sellersBody([signed])),
    'qwen3:0.6b',
    () => DISCOVERY_NOW,
    new AbortController().signal,
  );
}

function liveChoice(prices: typeof LOW) {
  const now = Date.now();
  return parseBuyerSellerChoice(
    {
      owner: '11111111111111111111111111111111',
      nodeId: 'a'.repeat(64),
      modelId: policy.model,
      variant: null,
      quantization: null,
      contextTokens: 2048,
      ...prices,
      expiresAt: now + 60_000,
    },
    now,
  );
}

async function sendRequest(
  request: ReturnType<typeof offerRequest>,
  live: ReturnType<typeof liveChoice>,
) {
  const ledger = budget();
  const client = devnetClient(ledger);
  let sent = 0;
  client.policy = () => policy;
  client.send = async () => {
    sent++;
    throw new Error('synthetic stop after the send boundary');
  };
  const frame = {};
  const handle = createX402Handlers(
    client,
    ledger,
    { contents: frame, mainFrame: () => frame, destroyed: () => false },
    async () => {},
    undefined,
    undefined,
    undefined,
    () => live,
  );
  const result = await handle({ sender: frame, senderFrame: frame }, [
    {
      action: X402_ACTION.SEND,
      id: randomUUID(),
      prompt: 'synthetic question',
      ...request,
    },
  ]);
  return { sent, result };
}

void test('a catalog reload at a higher rate leaves the picked rates unchanged, and the send is refused before anything is sent', async () => {
  const source = await discoverySeller({ modelId: 'qwen3:0.6b' });
  const picked = announcedModels(
    await snapshotOf(await listing(source, LOW)),
    DISCOVERY_NOW,
  )[0]!;
  const reloaded = announcedModels(
    await snapshotOf(await listing(source, HIGH)),
    DISCOVERY_NOW,
  )[0]!;
  assert.deepEqual(reloaded.prices, HIGH);
  const request = offerRequest(picked, policy.policyId);
  assert.deepEqual(request.shownPrices, LOW);
  const { sent, result } = await sendRequest(request, liveChoice(HIGH));
  assert.equal(sent, 0);
  assert.equal(result.failureReason, SESSION_CODES.PRICE_CHANGED);
});

void test('a conversation restored from its archive sends no offer and no rates until the model is picked again', () => {
  const chat = new ChatController('preview');
  const picked = {
    id: 'synthetic-model',
    name: 'qwen3:0.6b',
    free: false,
    offerId: 'synthetic-offer-1',
    prices: LOW,
  };
  chat.start('Question', picked, [], 'restored-run', () => DEMO_AUTH.APPROVED);
  const live = chat.getSnapshot().sessions[0]!.messages[1]!.model;
  assert.deepEqual(
    offerRequest(live, policy.policyId).offerId,
    'synthetic-offer-1',
  );
  const archive = projectChatArchive(chat.getSnapshot());
  assert.ok(archive);
  const restored = restoreChatArchive(archive);
  const model = restored.sessions[0]!.messages[1]!.model;
  assert.deepEqual(offerRequest(model, policy.policyId), {});
});
