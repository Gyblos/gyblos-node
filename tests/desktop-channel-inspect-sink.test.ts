import assert from 'node:assert/strict';
import test from 'node:test';

import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { CHANNEL_INSPECT_DIAGNOSTICS } from '@gyblos/desktop/funding-constants';
import { X402Client } from '@gyblos/desktop/x402-client';
import { BUYER_API, parseBuyerSellerChoice } from '@gyblos/protocol/buyer-api';
import { MODEL_IDS } from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { budget, policy, token } from './support/desktop-paid-chat';

const { phases: PHASES, codes: CODES } = CHANNEL_INSPECT_DIAGNOSTICS;
const CHANNEL_ID = '11111111111111111111111111111111';
const UNVERIFIED = {
  blocker: SESSION_CODES.STATUS_UNKNOWN,
  channelRemainingAtomic: null,
};

function seller() {
  return parseBuyerSellerChoice(
    {
      owner: CHANNEL_ID,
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
}

void test('the client sends an inspection failure to the diagnostic sink without its error text', async () => {
  const records: DiagnosticRecord[] = [];
  const client = new X402Client(
    budget(),
    async (url, init) => {
      if (init?.method !== 'POST') return Response.json(policy);
      assert.equal(
        new URL(String(url)).pathname,
        BUYER_API.CHANNEL_ELIGIBILITY_PATH,
      );
      throw new Error('canary-socket-detail');
    },
    SOLANA_NETWORKS.DEVNET,
    (record) => {
      records.push(record);
    },
  );
  await client.connect('http://127.0.0.1:8090/v1/chat/completions', token);
  assert.deepEqual(await client.inspectChannel(seller()), UNVERIFIED);
  assert.deepEqual(
    records.map((record) => [record.component, record.code, record.phase]),
    [
      [
        CHANNEL_INSPECT_DIAGNOSTICS.component,
        CODES.REQUEST_FAILED,
        PHASES.REQUEST,
      ],
    ],
  );
  assert.equal(JSON.stringify(records).includes('canary'), false);
});

void test('a diagnostic sink that throws does not change the unverified answer', async () => {
  const client = new X402Client(
    budget(),
    async (url, init) => {
      if (init?.method !== 'POST') return Response.json(policy);
      assert.equal(
        new URL(String(url)).pathname,
        BUYER_API.CHANNEL_ELIGIBILITY_PATH,
      );
      throw new Error('canary-socket-detail');
    },
    SOLANA_NETWORKS.DEVNET,
    () => {
      throw new Error('canary-sink-failure');
    },
  );
  await client.connect('http://127.0.0.1:8090/v1/chat/completions', token);
  assert.deepEqual(await client.inspectChannel(seller()), UNVERIFIED);
});
