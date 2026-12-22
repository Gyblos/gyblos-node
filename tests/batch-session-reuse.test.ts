import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test, type TestContext } from 'node:test';

import { createSolanaRpc } from '@solana/kit';
import { UPTO_CHANNEL_ACCOUNT } from 'x402-upto-metered';

import {
  batchSessionObserver,
  createBatchBuyer,
} from '@gyblos/payments-upto/batch-session';
import { PAYMENT_ERROR_CODES } from '@gyblos/protocol/constants';
import {
  SESSION_CODES,
  SESSION_STATES,
} from '@gyblos/protocol/payment-session';

import { openingFor } from '../packages/payments-upto/src/batch-session-checks';
import { initialRecord } from '../packages/payments-upto/src/batch-session-common';
import {
  openBatchStore,
  type BatchStore,
} from '../packages/payments-upto/src/batch-session-store';
import type { BatchRecord } from '../packages/payments-upto/src/batch-session-types';
import { unchangedStatus } from '../packages/payments-upto/src/channel-reconcile-evidence-reuse';
import { sessionRig } from './support/batch-session';

type Rig = Awaited<ReturnType<typeof sessionRig>>;

async function openingOf(rig: Rig) {
  await rig.buyer.dispose();
  await rig.seller().dispose();
  const buyer = await createBatchBuyer(rig.buyerOptions);
  const opening = openingFor(JSON.parse(await buyer.open()), rig.terms);
  await buyer.dispose();
  return opening;
}

async function journaled(state: BatchRecord['state']) {
  const rig = await sessionRig();
  const opening = await openingOf(rig);
  const store: BatchStore = await openBatchStore(
    { terms: rig.terms, paths: rig.sellerOptions.paths, now: rig.now },
    initialRecord(rig.terms, rig.now()),
  );
  const channelId = opening.voucher.channelId;
  await store.update((record) => {
    record.channelId = channelId;
    record.state = state;
    record.opening = opening;
    record.voucher = opening.voucher;
    if (state === SESSION_STATES.CLOSED)
      record.settlement = {
        channelId,
        chargedAtomic: '0',
        refundedAtomic: rig.terms.depositAtomic,
        transaction: opening.deposit.transaction,
      };
  });
  await store.dispose();
  return { rig, channelId };
}

async function observerFor(
  t: TestContext,
  rig: Rig,
  genesis = rig.terms.network.slice('solana:'.length) + '111111111111',
) {
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      const { id } = JSON.parse(body) as { id: number };
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ jsonrpc: '2.0', id, result: genesis }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const target = server.address();
  assert.ok(target && typeof target !== 'string');
  const rpcUrl = `http://127.0.0.1:${target.port}`;
  return batchSessionObserver({
    terms: rig.terms,
    paths: rig.sellerOptions.paths,
    rpc: createSolanaRpc(rpcUrl),
    rpcUrl,
  });
}

void test('a reused read falls back to a full read while the journal is opening, closing or closed', async (t) => {
  for (const state of [
    SESSION_STATES.OPENING,
    SESSION_STATES.CLOSING,
    SESSION_STATES.CLOSED,
  ]) {
    const { rig, channelId } = await journaled(state);
    const observer = await observerFor(t, rig);
    await assert.rejects(
      observer.reused(channelId),
      { code: SESSION_CODES.UNVERIFIED },
      `journal ${state} must not be reused`,
    );
  }
});

void test('a reused read falls back to a full read for a channel other than the one the open journal records', async (t) => {
  const { rig } = await journaled(SESSION_STATES.OPEN);
  const observer = await observerFor(t, rig);
  await assert.rejects(observer.reused(rig.terms.feePayer), {
    code: SESSION_CODES.UNVERIFIED,
  });
});

void test('a reused read reports open while the journal records this channel open', async (t) => {
  const { rig, channelId } = await journaled(SESSION_STATES.OPEN);
  const observer = await observerFor(t, rig);
  assert.equal(await observer.reused(channelId), SESSION_STATES.OPEN);
});

void test('a reused read checks no genesis hash, while the status read that opens the reuse window refuses another network', async (t) => {
  const { rig, channelId } = await journaled(SESSION_STATES.OPEN);
  const observer = await observerFor(t, rig, 'wrong-network');
  assert.equal(await observer.reused(channelId), SESSION_STATES.OPEN);
  await assert.rejects(
    observer.status(channelId, new AbortController().signal),
    { code: PAYMENT_ERROR_CODES.UNTRUSTED_TERMS },
  );
});

void test('the read of an unchanged channel answers its slot only when the RPC sent an integer slot', async () => {
  const { rig, channelId } = await journaled(SESSION_STATES.OPEN);
  for (const [slot, expected] of [
    [100n, 100n],
    [100.5, undefined],
    ['100', undefined],
    [null, undefined],
  ] as const) {
    const answer = { context: { slot } };
    const state = {
      options: { paths: rig.sellerOptions.paths },
      terms: rig.terms,
      rpc: { getAccountInfo: () => ({ send: async () => answer }) },
    };
    const read: Parameters<typeof unchangedStatus>[3] = async (
      _,
      { reader },
    ) => {
      await reader.account(channelId);
      return Object.assign(Object.create(null), {
        status: UPTO_CHANNEL_ACCOUNT.statuses.OPEN,
        settlement: { settled: 0n },
      });
    };
    assert.equal(
      await unchangedStatus(
        Object.assign(Object.create(null), state),
        channelId,
        new AbortController().signal,
        read,
      ),
      expected,
      String(slot),
    );
  }
});
