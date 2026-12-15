// Exercises durable desktop spending permission without wallets, engines or chain calls.
import assert from 'node:assert/strict';
import test from 'node:test';

import { X402Budget } from '@gyblos/desktop/x402-budget';
import type { X402Summary } from '@gyblos/desktop/x402-model';
import { BUYER_API, type BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

const policy: BuyerApiPolicy = {
  version: BUYER_API.VERSION,
  policyId: '00000000-0000-4000-8000-000000000001',
  model: 'qwen3:0.6b',
  maxTokens: 128,
  maxAtomic: '100',
  network: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  mint: '11111111111111111111111111111111',
  payer: '11111111111111111111111111111111',
};
function memory() {
  let saved: string | undefined;
  return {
    read: async () => saved,
    write: async (text: string) => {
      saved = text;
    },
  };
}
void test('x402 reserves before dispatch and retains uncertainty after restart', async () => {
  const files = memory();
  const budget = new X402Budget(files);
  await budget.authorize(policy, '200');
  await budget.reserve('request-1');
  const restored = new X402Budget(files);
  assert.equal((await restored.summary()).blocked, true);
  await assert.rejects(() => restored.authorize(policy, '200'));
  await assert.rejects(() => restored.finish());
});
void test('x402 confirmed charge releases only the unused reservation', async () => {
  const budget = new X402Budget(memory());
  await budget.authorize(policy, '150');
  await budget.reserve('request-1');
  await budget.complete('request-1', {
    chargeAtomic: '40',
    transaction: '2'.repeat(88),
    free: false,
  });
  assert.equal((await budget.summary()).spentAtomic, '40');
  await budget.reserve('request-2');
  await budget.complete('request-2', {
    chargeAtomic: '30',
    transaction: '3'.repeat(88),
    free: false,
  });
  await assert.rejects(() => budget.reserve('request-3'));
  const closed = await budget.finish();
  assert.equal(closed.active, false);
  assert.equal(closed.records.length, 2);
});
void test('x402 persistence failure prevents dispatch reservation', async () => {
  const files = memory();
  const budget = new X402Budget(files);
  await budget.authorize(policy, '200');
  files.write = async () => {
    throw new Error('disk unavailable');
  };
  await assert.rejects(() => budget.reserve('request-1'));
  assert.equal((await budget.summary()).blocked, true);
});
void test('x402 free execution releases reservation without a transaction', async () => {
  const budget = new X402Budget(memory());
  await budget.authorize(policy, '100');
  await budget.reserve('request-1');
  await budget.complete('request-1', {
    chargeAtomic: '0',
    transaction: null,
    free: true,
  });
  const state = await budget.summary();
  assert.equal(state.spentAtomic, '0');
  assert.equal(state.blocked, false);
  assert.equal(state.records[0]?.transaction, null);
});

void test('x402 rejects inconsistent saved totals, policies and duplicate records without overwriting', async () => {
  const changes: Array<(summary: X402Summary) => void> = [
    (summary) => {
      summary.spentAtomic = '0';
    },
    (summary) => {
      summary.records.push(structuredClone(summary.records[0]!));
      summary.spentAtomic = '160';
      summary.limitAtomic = '200';
    },
    (summary) => {
      summary.records[0]!.policy = { ...policy, model: 'other-model' };
    },
    (summary) => {
      summary.records[0]!.chargeAtomic = '101';
      summary.spentAtomic = '101';
      summary.limitAtomic = '200';
    },
  ];
  for (const change of changes) {
    const files = memory();
    const ledger = new X402Budget(files);
    await ledger.authorize(policy, '100');
    await ledger.reserve('confirmed-request');
    await ledger.complete('confirmed-request', {
      chargeAtomic: '80',
      transaction: '2'.repeat(88),
      free: false,
    });
    const summary = await ledger.summary();
    change(summary);
    const corrupted = JSON.stringify({ version: 1, pending: null, summary });
    await files.write(corrupted);
    const restored = new X402Budget(files);
    await assert.rejects(() => restored.summary());
    await assert.rejects(() => restored.reserve('another-request'));
    assert.equal(await files.read(), corrupted);
  }
});
const LEGACY_BUYER_API_VERSION = 1;
const UNKNOWN_BUYER_API_VERSION = 3;
async function savedWithPolicyVersion(version: number) {
  const files = memory();
  const budget = new X402Budget(files);
  await budget.authorize(policy, '150');
  await budget.reserve('request-1');
  await budget.complete('request-1', {
    chargeAtomic: '40',
    transaction: '2'.repeat(88),
    free: false,
  });
  const saved = JSON.parse((await files.read()) ?? '') as {
    summary: {
      policy: { version: number };
      records: { policy: { version: number } }[];
    };
  };
  saved.summary.policy.version = version;
  for (const record of saved.summary.records) record.policy.version = version;
  await files.write(JSON.stringify(saved));
  return files;
}
void test('x402 loads a spending record saved under buyer API version 1', async () => {
  const restored = new X402Budget(
    await savedWithPolicyVersion(LEGACY_BUYER_API_VERSION),
  );
  const summary = await restored.summary();
  assert.equal(summary.spentAtomic, '40');
  assert.equal(summary.policy?.maxAtomic, '100');
  assert.equal(summary.policy?.version, BUYER_API.VERSION);
  assert.equal(summary.records.length, 1);
});
void test('x402 still refuses a spending record from an unknown buyer API version', async () => {
  const restored = new X402Budget(
    await savedWithPolicyVersion(UNKNOWN_BUYER_API_VERSION),
  );
  await assert.rejects(() => restored.summary());
});
