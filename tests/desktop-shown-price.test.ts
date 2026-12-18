import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { X402Budget } from '@gyblos/desktop/x402-budget';
import { createX402Handlers } from '@gyblos/desktop/x402-handlers';
import { X402_ACTION } from '@gyblos/desktop/x402-model';
import { parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { devnetClient } from './support/desktop-network';
import { budget, policy } from './support/desktop-paid-chat';

const OFFER_ID = 'synthetic-offer-1';

function liveChoice(inputAtomicPerMtok: string, outputAtomicPerMtok: string) {
  const now = Date.now();
  return parseBuyerSellerChoice(
    {
      owner: '11111111111111111111111111111111',
      nodeId: 'a'.repeat(64),
      modelId: policy.model,
      variant: null,
      quantization: null,
      contextTokens: 2048,
      inputAtomicPerMtok,
      outputAtomicPerMtok,
      expiresAt: now + 60_000,
    },
    now,
  );
}

async function sendAfterPick(
  shownPrices: unknown,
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
      offerId: OFFER_ID,
      policyId: policy.policyId,
      ...(shownPrices !== undefined && { shownPrices }),
    },
  ]);
  return { sent, result };
}

async function sendWithoutPick() {
  const ledger = budget();
  const client = devnetClient(ledger);
  client.policy = () => policy;
  client.send = async () => {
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
    () => liveChoice('30', '90'),
  );
  return handle({ sender: frame, senderFrame: frame }, [
    {
      action: X402_ACTION.SEND,
      id: randomUUID(),
      prompt: 'synthetic question',
      policyId: policy.policyId,
    },
  ]);
}

void test('a paid send with no seller picked asks for a seller before sending', async () => {
  const result = await sendWithoutPick();
  assert.equal(result.error, 'Select a seller before sending.');
});

const shown = (inputAtomicPerMtok: string, outputAtomicPerMtok: string) => ({
  inputAtomicPerMtok,
  outputAtomicPerMtok,
});

void test('a seller that raised its input rate after the pick is refused before anything is sent', async () => {
  const { sent, result } = await sendAfterPick(
    shown('30', '90'),
    liveChoice('60', '90'),
  );
  assert.equal(sent, 0);
  assert.equal(result.failureReason, SESSION_CODES.PRICE_CHANGED);
});

void test('a seller that raised only its output rate after the pick is refused before anything is sent', async () => {
  const { sent, result } = await sendAfterPick(
    shown('30', '90'),
    liveChoice('30', '120'),
  );
  assert.equal(sent, 0);
  assert.equal(result.failureReason, SESSION_CODES.PRICE_CHANGED);
});

void test('a lower live rate after the pick is paid', async () => {
  const { sent, result } = await sendAfterPick(
    shown('30', '90'),
    liveChoice('20', '80'),
  );
  assert.equal(sent, 1);
  assert.notEqual(result.failureReason, SESSION_CODES.PRICE_CHANGED);
});

void test('an unchanged live rate after the pick is paid', async () => {
  const { sent, result } = await sendAfterPick(
    shown('30', '90'),
    liveChoice('30', '90'),
  );
  assert.equal(sent, 1);
  assert.notEqual(result.failureReason, SESSION_CODES.PRICE_CHANGED);
});

void test('a paid send without the rates the buyer saw is refused as untrusted input', async () => {
  const { sent, result } = await sendAfterPick(
    undefined,
    liveChoice('30', '90'),
  );
  assert.equal(sent, 0);
  assert.match(
    result.error ?? '',
    /Pick the model again from the model menu to confirm its price/,
  );
});

void test('malformed rates from the renderer are refused as untrusted input', async () => {
  for (const malformed of [
    shown('-1', '90'),
    shown('thirty', '90'),
    { inputAtomicPerMtok: '30' },
    'not an object',
  ]) {
    const { sent, result } = await sendAfterPick(
      malformed,
      liveChoice('30', '90'),
    );
    assert.equal(sent, 0);
    assert.match(
      result.error ?? '',
      /Pick the model again from the model menu to confirm its price/,
    );
  }
});
