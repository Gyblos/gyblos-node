import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { adoptedPool } from './support/adopted-pool';

type Json = Record<string, unknown>;

const QUESTION_DIGEST = hex(0xaa, 64);
const ANSWERED_REQUEST = hex(2, 32);
const UNACCEPTED_REQUEST = hex(3, 32);
const BLOCK_VERSION = 2;
const RENEWAL_VERSION = 3;

function hex(value: number, width: number) {
  return value.toString(16).padStart(width, '0');
}

function interruptedGeneration(record: Json): Json {
  const current: Json = { ...record };
  delete current.history;
  const terms = current.terms as Json;
  return {
    ...current,
    version: BLOCK_VERSION,
    terms: { ...terms, expiresAt: (terms.expiresAt as number) - 1000 },
    requests: {
      [ANSWERED_REQUEST]: {
        requestId: ANSWERED_REQUEST,
        requestDigest: hex(2, 64),
        maxAtomic: '200',
        bill: null,
        accepted: false,
      },
    },
    blocks: {
      [ANSWERED_REQUEST]: {
        questionDigest: QUESTION_DIGEST,
        baseAtomic: '0',
        accepted: {
          index: 0,
          digest: hex(0xbb, 64),
          usage: { inputTokens: 1, outputTokens: 1 },
          bill: {
            requestId: ANSWERED_REQUEST,
            requestDigest: hex(2, 64),
            maxAtomic: '200',
            chargedAtomic: '40',
            cumulativeAtomic: '40',
          },
          terminal: false,
        },
        pending: null,
      },
    },
  };
}

async function closedLegacy(t: { after(run: () => Promise<void>): void }) {
  const { f, buyer, signal } = await adoptedPool(
    t,
    [],
    CHANNEL_WHEN_EXHAUSTED.CONTINUE,
  );
  await buyer.returnExpired(signal);
  f.a.time(f.a.terms.expiresAt + 1);
  await f.a.seller().close();
  await buyer.returnExpired(signal);
  const record = JSON.parse(
    await readFile(f.paths.legacy.state, 'utf8'),
  ) as Json;
  return { f, buyer, signal, record };
}

void test('a closed, settled legacy journal without interrupted history is withdrawn by a reconcile', async (t) => {
  const { f, buyer, signal } = await closedLegacy(t);
  assert.ok(await buyer.reconcile(signal));
  assert.equal((await f.options.inspect()).length, 0);
});

void test('a closed, settled legacy journal whose history holds an interrupted answer makes the pool refuse a reconcile', async (t) => {
  const { f, buyer, signal, record } = await closedLegacy(t);
  await writeFile(
    f.paths.legacy.state,
    JSON.stringify({
      ...record,
      version: RENEWAL_VERSION,
      history: [interruptedGeneration(record)],
    }),
    { mode: 0o600 },
  );
  await assert.rejects(buyer.reconcile(signal), {
    code: SESSION_CODES.UNVERIFIED,
  });
});

void test('a closed, settled legacy journal with an unaccepted request is not withdrawn by a reconcile', async (t) => {
  const { f, buyer, signal, record } = await closedLegacy(t);
  await writeFile(
    f.paths.legacy.state,
    JSON.stringify({
      ...record,
      requests: {
        ...(record.requests as Json),
        [UNACCEPTED_REQUEST]: {
          requestId: UNACCEPTED_REQUEST,
          requestDigest: hex(3, 64),
          maxAtomic: '200',
          bill: null,
          accepted: false,
        },
      },
    }),
    { mode: 0o600 },
  );
  await buyer.reconcile(signal).catch(() => undefined);
  assert.equal((await f.options.inspect()).length, 1);
});

void test('a closed, settled legacy journal whose history holds an unaccepted request is not withdrawn by a reconcile', async (t) => {
  const { f, buyer, signal, record } = await closedLegacy(t);
  const terms = record.terms as Json;
  await writeFile(
    f.paths.legacy.state,
    JSON.stringify({
      ...record,
      version: RENEWAL_VERSION,
      history: [
        {
          ...record,
          version: BLOCK_VERSION,
          terms: { ...terms, expiresAt: (terms.expiresAt as number) - 1000 },
          cumulativeAtomic: '0',
          voucher: { ...(record.voucher as Json), maxClaimableAmount: '0' },
          blocks: {},
          closing: null,
          settlement: {
            channelId: record.channelId,
            chargedAtomic: '0',
            refundedAtomic: terms.depositAtomic,
            transaction: 'syntheticConfirmedClose',
          },
          requests: {
            [UNACCEPTED_REQUEST]: {
              requestId: UNACCEPTED_REQUEST,
              requestDigest: hex(3, 64),
              maxAtomic: '200',
              bill: null,
              accepted: false,
            },
          },
        },
      ],
    }),
    { mode: 0o600 },
  );
  await buyer.reconcile(signal).catch(() => undefined);
  assert.equal((await f.options.inspect()).length, 1);
});
void test('a legacy journal with an interrupted answer, withdrawn from the pool, is refused when the pool is read', async (t) => {
  const { f, buyer, signal } = await closedLegacy(t);
  await buyer.reconcile(signal);
  assert.equal((await f.options.inspect()).length, 0);
  const current = JSON.parse(
    await readFile(f.paths.legacy.state, 'utf8'),
  ) as Json;
  await writeFile(
    f.paths.legacy.state,
    JSON.stringify({
      ...current,
      version: RENEWAL_VERSION,
      history: [interruptedGeneration(current)],
    }),
    { mode: 0o600 },
  );
  await assert.rejects(f.options.inspect(), {
    code: SESSION_CODES.UNVERIFIED,
  });
});
