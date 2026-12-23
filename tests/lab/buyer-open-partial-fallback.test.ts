import assert from 'node:assert/strict';
import { link, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

import { batchPoolPathsIn } from '@gyblos/config';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import { inspectBatchPool } from '@gyblos/payments-upto/batch-session';
import {
  BUYER_API,
  parseBuyerApiPolicy,
  type BuyerSellerChoice,
} from '@gyblos/protocol/buyer-api';
import {
  FREE_CHAT_ROLES,
  MODEL_IDS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { acceptanceWait } from '../support/acceptance-wait';
import { buyerChannel } from '../support/buyer-channel';
import { HTTP_MULTI_METHODS } from '../support/http-multiseller-constants';
import { httpMultisellerHost } from '../support/http-multiseller-host';
import { httpMultiText } from '../support/http-multiseller-http';
import { httpMultiListedAgain } from '../support/http-multiseller-listed';
import { NATIVE_CAPABILITY } from '../support/native-runtime';
import { interruptedFragment } from '../support/opencode-interruption';
import { buyerClient } from '../support/session-product-client';

function stuck(
  error: unknown,
  started: number,
  rows: Awaited<ReturnType<typeof inspectBatchPool>>,
  host: Awaited<ReturnType<typeof httpMultisellerHost>>,
) {
  return `${String(error)} after ${Date.now() - started} ms: ${JSON.stringify({
    rows: rows.map(({ ready, requestId, uncertain }) => ({
      ready,
      requestId,
      uncertain,
    })),
    calls: host.ledger.calls.map((call) => [call.type, call.at - started]),
  })}`;
}

function streamed(body: string) {
  return [...body.matchAll(/"content":("(?:[^"\\]|\\.)*")/g)]
    .map(([, text]) => String(JSON.parse(text!)))
    .join('');
}
void test(
  'open paid Auto uses an independently published free seller after a settled interruption and rejects replay',
  { skip: NATIVE_CAPABILITY.transportSkip },
  async (t) => {
    const request = globalThis.fetch;
    const host = await httpMultisellerHost(
      undefined,
      null,
      OFFER_PRICING_KINDS.FREE,
    );
    t.after(host.close);
    const a = host.sellers[0]!;
    const b = host.sellers[1]!;
    const priceA = host.catalogPrices.get(a.role.nodeId);
    const priceB = host.catalogPrices.get(b.role.nodeId);
    assert.ok(priceA && BigInt(priceA.outputAtomicPerMtok) > 0n);
    assert.equal(priceB?.inputAtomicPerMtok, '0');
    assert.equal(priceB?.outputAtomicPerMtok, '0');
    let available = a.role.nodeId;
    const list = host.index.storage.list.bind(host.index.storage);
    host.index.storage.list = async (query) =>
      (await list(query)).filter((row) => row.nodeId === available);
    const { delegated } = await buyerClient(host, request, '100000');
    const ask = (content: string, signal: AbortSignal = host.signal) =>
      request(host.buyer().url, {
        method: 'POST',
        signal,
        headers: {
          authorization: 'Bearer ' + delegated,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model: MODEL_IDS.QWEN3_0_6B,
          messages: [{ role: FREE_CHAT_ROLES.USER, content }],
          max_completion_tokens: 128,
          stream: true,
        }),
      });
    await a.call(HTTP_MULTI_METHODS.HOLD);
    const cut = new AbortController();
    t.after(() => cut.abort());
    const response = await ask(
      'interrupted question',
      AbortSignal.any([host.signal, cut.signal]),
    );
    assert.equal(response.status, 200);
    assert.ok(response.body);
    const reader = response.body.getReader();
    let text = '';
    while (!text.includes(interruptedFragment.trim())) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      text += Buffer.from(chunk.value).toString();
    }
    const started = Date.now();
    cut.abort();
    await acceptanceWait(
      async () => (await a.health()).cancellations === 1,
      host.signal,
    );
    let rows: Awaited<ReturnType<typeof inspectBatchPool>> = [];
    await acceptanceWait(
      async () => {
        rows = await inspectBatchPool(batchPoolPathsIn(process.env));
        return rows.every((row) => row.requestId === null && !row.uncertain);
      },
      host.signal,
      2 * BUYER_PAYMENT_REVIEW.deadlineMs + BUYER_PAYMENT_REVIEW.followUpMs,
    ).catch((error: unknown) => assert.fail(stuck(error, started, rows, host)));
    const record = await buyerChannel();
    assert.ok(record?.snapshot.channelId);
    const { channelId, cumulativeAtomic } = record.snapshot;
    assert.ok(BigInt(cumulativeAtomic) > 0n);
    host.ledger.settled.set(channelId, {
      channelId,
      chargedAtomic: cumulativeAtomic,
      refundedAtomic: String(
        BigInt(record.terms.depositAtomic) - BigInt(cumulativeAtomic),
      ),
      transaction: 'syntheticConfirmedClose',
    });
    available = b.role.nodeId;
    const reads = host.index.counts().reads;
    const fresh = await ask('fresh question');
    const answer = await fresh.text();
    assert.equal(fresh.status, 200, answer);
    assert.ok(answer.includes(httpMultiText(1)), answer);
    assert.ok(host.index.counts().reads > reads);
    await httpMultiListedAgain(host, list, b.role.nodeId);
    const replay = await ask('interrupted question');
    assert.ok(!replay.ok);
    assert.match(await replay.text(), new RegExp(SESSION_CODES.STATUS_UNKNOWN));
    assert.equal((await a.health()).generations, 1);
    assert.equal((await b.health()).generations, 1);
    assert.deepEqual(
      host.ledger.calls.map((call) => [call.seller, call.type]),
      [
        [a.role.nodeId, 'deposit'],
        [a.role.nodeId, 'refund'],
      ],
    );
  },
);

async function askSeller(
  host: Awaited<ReturnType<typeof httpMultisellerHost>>,
  owner: Awaited<ReturnType<typeof buyerClient>>['owner'],
  seller: { nodeId: string; owner: string },
  content: string,
) {
  const url = host.buyer().url;
  const policy = parseBuyerApiPolicy(
    await (await owner(new URL(BUYER_API.STATUS_PATH, url))).json(),
  );
  const { inputAtomicPerMtok, outputAtomicPerMtok } = host.catalogPrices.get(
    seller.nodeId,
  )!;
  const choice: BuyerSellerChoice = {
    modelId: MODEL_IDS.QWEN3_0_6B,
    variant: null,
    quantization: 'Q4_K_M',
    owner: seller.owner,
    nodeId: seller.nodeId,
    contextTokens: 64000,
    expiresAt: Date.now() + 60_000,
    inputAtomicPerMtok,
    outputAtomicPerMtok,
  };
  return owner(new URL(BUYER_API.CHANNEL_CHAT_PATH, url), {
    method: 'POST',
    signal: host.signal,
    headers: {
      'content-type': 'application/json',
      'if-match': JSON.stringify(policy.policyId),
    },
    body: JSON.stringify({
      [BUYER_API.SELLER_CHOICE_FIELD]: choice,
      model: MODEL_IDS.QWEN3_0_6B,
      messages: [{ role: FREE_CHAT_ROLES.USER, content }],
      max_completion_tokens: 128,
      stream: true,
    }),
  });
}

for (const chosen of [false, true])
  void test(
    `after a settled interruption another paid seller answers at once and the same seller${chosen ? ', now chosen by hand,' : ''} opens a new channel`,
    { skip: NATIVE_CAPABILITY.transportSkip },
    async (t) => {
      const request = globalThis.fetch;
      const host = await httpMultisellerHost(
        undefined,
        null,
        OFFER_PRICING_KINDS.PAID,
      );
      t.after(host.close);
      const a = host.sellers[0]!;
      const b = host.sellers[1]!;
      let available = a.role.nodeId;
      const list = host.index.storage.list.bind(host.index.storage);
      host.index.storage.list = async (query) =>
        (await list(query)).filter((row) => row.nodeId === available);
      const { delegated, owner } = await buyerClient(host, request, '100000');
      const ask = (content: string, signal: AbortSignal = host.signal) =>
        request(host.buyer().url, {
          method: 'POST',
          signal,
          headers: {
            authorization: 'Bearer ' + delegated,
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            model: MODEL_IDS.QWEN3_0_6B,
            messages: [{ role: FREE_CHAT_ROLES.USER, content }],
            max_completion_tokens: 128,
            stream: true,
          }),
        });
      await a.call(HTTP_MULTI_METHODS.HOLD);
      const cut = new AbortController();
      t.after(() => cut.abort());
      const response = await ask(
        'interrupted question',
        AbortSignal.any([host.signal, cut.signal]),
      );
      assert.equal(response.status, 200);
      assert.ok(response.body);
      const reader = response.body.getReader();
      let text = '';
      while (!text.includes(interruptedFragment.trim())) {
        const chunk = await reader.read();
        assert.ok(!chunk.done);
        text += Buffer.from(chunk.value).toString();
      }
      cut.abort();
      await acceptanceWait(
        async () => (await a.health()).cancellations === 1,
        host.signal,
      );
      await acceptanceWait(
        async () =>
          (await inspectBatchPool(batchPoolPathsIn(process.env))).every(
            (row) => row.requestId === null && !row.uncertain,
          ),
        host.signal,
        2 * BUYER_PAYMENT_REVIEW.deadlineMs + BUYER_PAYMENT_REVIEW.followUpMs,
      );
      await a.call(HTTP_MULTI_METHODS.RELEASE);
      available = b.role.nodeId;
      const other = await ask('question for another seller');
      const otherAnswer = await other.text();
      assert.equal(other.status, 200, otherAnswer);
      assert.ok(streamed(otherAnswer).includes(httpMultiText(1)), otherAnswer);
      available = a.role.nodeId;
      await b.call(HTTP_MULTI_METHODS.STOP);
      await httpMultiListedAgain(host, list, a.role.nodeId);
      const again = chosen
        ? await askSeller(host, owner, a.role, 'question for the same seller')
        : await ask('question for the same seller');
      const sameAnswer = await again.text();
      assert.equal(again.status, 200, sameAnswer);
      assert.ok(
        streamed(sameAnswer).includes(interruptedFragment.trim()),
        sameAnswer,
      );
      assert.match(sameAnswer, /"finish_reason":"stop"/);
      await httpMultiListedAgain(host, list, a.role.nodeId);
      const replay = await ask('interrupted question');
      assert.ok(!replay.ok);
      assert.match(
        await replay.text(),
        new RegExp(SESSION_CODES.STATUS_UNKNOWN),
      );
      assert.deepEqual(
        host.ledger.calls.map((call) => [call.seller, call.type]),
        [
          [a.role.nodeId, 'deposit'],
          [a.role.nodeId, 'refund'],
          [b.role.nodeId, 'deposit'],
          [a.role.nodeId, 'deposit'],
        ],
      );
    },
  );

function lateCase(
  name: string,
  delay: (
    ledger: Awaited<ReturnType<typeof httpMultisellerHost>>['ledger'],
  ) => (() => void) | void,
) {
  void test(name, { skip: NATIVE_CAPABILITY.transportSkip }, async (t) => {
    const request = globalThis.fetch;
    const host = await httpMultisellerHost(
      undefined,
      null,
      OFFER_PRICING_KINDS.FREE,
    );
    t.after(host.close);
    const a = host.sellers[0]!;
    const list = host.index.storage.list.bind(host.index.storage);
    host.index.storage.list = async (query) =>
      (await list(query)).filter((row) => row.nodeId === a.role.nodeId);
    const { delegated } = await buyerClient(host, request, '100000');
    await a.call(HTTP_MULTI_METHODS.HOLD);
    const check = delay(host.ledger);
    const cut = new AbortController();
    t.after(() => cut.abort());
    const response = await request(host.buyer().url, {
      method: 'POST',
      signal: AbortSignal.any([host.signal, cut.signal]),
      headers: {
        authorization: 'Bearer ' + delegated,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL_IDS.QWEN3_0_6B,
        messages: [{ role: FREE_CHAT_ROLES.USER, content: 'late settlement' }],
        max_completion_tokens: 128,
        stream: true,
      }),
    });
    assert.equal(response.status, 200);
    assert.ok(response.body);
    const reader = response.body.getReader();
    let text = '';
    while (!text.includes(interruptedFragment.trim())) {
      const chunk = await reader.read();
      assert.ok(!chunk.done);
      text += Buffer.from(chunk.value).toString();
    }
    const started = Date.now();
    cut.abort();
    await acceptanceWait(
      async () => (await a.health()).cancellations === 1,
      host.signal,
    );
    let rows: Awaited<ReturnType<typeof inspectBatchPool>> = [];
    await acceptanceWait(
      async () => {
        const read = await inspectBatchPool(
          batchPoolPathsIn(process.env),
        ).catch(() => undefined);
        if (!read) return false;
        rows = read;
        return rows.every((row) => row.requestId === null && !row.uncertain);
      },
      host.signal,
      2 * BUYER_PAYMENT_REVIEW.deadlineMs + BUYER_PAYMENT_REVIEW.followUpMs,
    ).catch((error: unknown) => assert.fail(stuck(error, started, rows, host)));
    assert.ok(Date.now() - started > BUYER_PAYMENT_REVIEW.offsetsMs.at(-1)!);
    check?.();
    assert.deepEqual(
      host.ledger.calls.map((call) => [call.seller, call.type]),
      [
        [a.role.nodeId, 'deposit'],
        [a.role.nodeId, 'refund'],
      ],
    );
  });
}

lateCase(
  'an interrupted paid request whose settlement shows after the review window clears on a follow-up review',
  (ledger) =>
    ledger.delaySettlements(BUYER_PAYMENT_REVIEW.offsetsMs.at(-1)! + 1000),
);
lateCase(
  'an interrupted paid request whose charge is proven before its pool row clears gets the row reconciled on a follow-up',
  (ledger) =>
    ledger.delayPoolSettlements(BUYER_PAYMENT_REVIEW.deadlineMs + 2000),
);
lateCase(
  'an interrupted paid request whose pool state is held right after its charge is proven still gets the row reconciled on a follow-up',
  (ledger) => {
    ledger.delayPoolSettlements(BUYER_PAYMENT_REVIEW.deadlineMs + 2000);
    let held = false;
    ledger.holdPoolAfterKeyProof(async () => {
      const second = join(process.env.GYBLOS_HOME!, 'held-pool-state');
      await link(batchPoolPathsIn(process.env).state, second);
      held = true;
      setTimeout(() => void rm(second, { force: true }), 2000).unref();
    });
    return () => assert.ok(held, 'the pool state was held after the proof');
  },
);
