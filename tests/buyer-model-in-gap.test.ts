import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BUYER_DISCOVERY,
  FREE_BUYER,
  MODEL_LOOKUP,
} from '@gyblos/buyer/constants';
import { answeredSellers } from '@gyblos/buyer/known-sellers';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { GAP_MS, gapBuyer, gapIndex } from './support/index-gap';

const MODEL = MODEL_IDS.LLAMA_3_3_70B;
const OTHER = MODEL_IDS.GEMMA_4_26B;
const PRICE = '1000';
const FREE = '0';
const NOBODY =
  'No seller is offering this model right now; try again later or choose another model.';
const REREAD = `?${BUYER_DISCOVERY.rereadPageSize}`;
const lookups = (reads: readonly string[]) =>
  reads.filter((read) => read.endsWith(REREAD));

void test('a first question for the only model, whose seller is renewing, is answered', async (t) => {
  const index = await gapIndex(t);
  const seller = index.seller(MODEL, PRICE);
  await seller.list();
  await seller.renew();
  const buyer = await gapBuyer(t);
  const first = await buyer.ask(MODEL);
  assert.deepEqual([first.status, first.message], [200, undefined]);
  assert.equal((await buyer.ask(MODEL)).status, 200);
  assert.deepEqual(buyer.answered, [MODEL, MODEL]);
  assert.deepEqual(index.reads, ['/models', MODEL + REREAD]);
});

void test('a model whose seller renews is answered while another model is listed', async (t) => {
  const index = await gapIndex(t);
  await index.seller(OTHER, PRICE).list();
  const seller = index.seller(MODEL, PRICE);
  await seller.list();
  await seller.renew();
  const buyer = await gapBuyer(t);
  const first = await buyer.ask(MODEL);
  assert.deepEqual([first.status, first.message], [200, undefined]);
  assert.equal((await buyer.ask(OTHER)).status, 200);
});

void test('a model whose seller starts renewing between the two reads of the list is answered', async (t) => {
  const index = await gapIndex(t);
  const seller = index.seller(MODEL, PRICE);
  await seller.list();
  const buyer = await gapBuyer(t);
  index.onRead(async (read) => {
    if (read === '/models') await seller.renew();
  });
  const first = await buyer.ask(MODEL);
  assert.deepEqual([first.status, first.message], [200, undefined]);
});

void test('a buyer with a channel but no recent answer is served the same way', async (t) => {
  const index = await gapIndex(t);
  const seller = index.seller(MODEL, PRICE);
  await seller.list();
  await seller.renew();
  const buyer = await gapBuyer(
    t,
    answeredSellers(async () => ['seller']).known,
  );
  assert.equal((await buyer.ask(MODEL)).status, 200);
});

void test('a free-only key finds the free offer of a renewing seller, alone or beside a paid one', async (t) => {
  for (const paid of [false, true]) {
    const index = await gapIndex(t);
    if (paid) await index.seller(MODEL, PRICE).list();
    const seller = index.seller(MODEL, FREE);
    await seller.list();
    await seller.renew();
    const buyer = await gapBuyer(t);
    const key = await buyer.freeKey();
    const first = await buyer.ask(MODEL, key);
    assert.deepEqual([first.status, first.message], [200, undefined]);
    t.mock.restoreAll();
  }
});

void test('a free-only key is still refused a model that is only paid', async (t) => {
  const index = await gapIndex(t);
  const seller = index.seller(MODEL, PRICE);
  await seller.list();
  await seller.renew();
  const buyer = await gapBuyer(t);
  assert.equal((await buyer.ask(MODEL, await buyer.freeKey())).status, 404);
  assert.deepEqual(buyer.answered, []);
});

void test('the names written for OpenRouter find a renewing seller', async (t) => {
  const index = await gapIndex(t);
  const seller = index.seller(MODEL, PRICE);
  await seller.list();
  await seller.renew();
  const buyer = await gapBuyer(t);
  assert.equal((await buyer.ask(`meta/${MODEL}:nitro`)).status, 200);
});

void test('a wrong name waits once for each reading of the list and keeps its message', async (t) => {
  const index = await gapIndex(t);
  const buyer = await gapBuyer(t);
  const first = await buyer.ask('wrong-name');
  assert.deepEqual([first.status, first.message], [404, NOBODY]);
  assert.ok(first.ms < BUYER_DISCOVERY.renewalWaitMs + GAP_MS, `${first.ms}`);
  const second = await buyer.ask('wrong-name');
  assert.deepEqual([second.status, second.message], [404, NOBODY]);
  assert.ok(second.ms < BUYER_DISCOVERY.renewalWaitMs / 2, `${second.ms}`);
  assert.deepEqual(index.reads, ['/models', `wrong-name${REREAD}`]);
});

void test('many wrong names cost a bounded number of reads, and share the wait', async (t) => {
  const index = await gapIndex(t);
  await index.seller(OTHER, PRICE).list();
  const buyer = await gapBuyer(t);
  const started = performance.now();
  for (let round = 0; round < 5; round++) {
    const answers = await Promise.all(
      Array.from({ length: FREE_BUYER.maxHttpRequests }, (_, name) =>
        buyer.ask(`wrong-${round}-${name}`),
      ),
    );
    assert.ok(answers.every(({ status }) => status === 404));
  }
  assert.equal(lookups(index.reads).length, MODEL_LOOKUP.maxReads);
  assert.ok(
    performance.now() - started < 2 * BUYER_DISCOVERY.renewalWaitMs,
    'the wrong names waited one after another',
  );
  assert.equal((await buyer.ask(OTHER)).status, 200);
});

void test('an index that fails after the first reading keeps the refusal', async (t) => {
  const index = await gapIndex(t);
  const buyer = await gapBuyer(t);
  index.onRead(async () => index.fail());
  const first = await buyer.ask(MODEL);
  assert.deepEqual([first.status, first.message], [404, NOBODY]);
  assert.equal((await buyer.ask(MODEL)).status, 404);
  assert.equal(lookups(index.reads).length, 1);
});

void test('a name with a prefix and a suffix is looked up without them first', async (t) => {
  const index = await gapIndex(t);
  const seller = index.seller(MODEL, PRICE);
  await seller.list();
  await seller.renew();
  const buyer = await gapBuyer(t);
  const wrong = Array.from(
    { length: MODEL_LOOKUP.maxReads - 1 },
    (_, name) => `wrong-${name}`,
  );
  await buyer.ask(wrong[0]!, undefined, wrong.slice(1));
  assert.equal(lookups(index.reads).length, MODEL_LOOKUP.maxReads - 1);
  assert.equal((await buyer.ask(`meta/${MODEL}:nitro`)).status, 200);
  assert.equal(lookups(index.reads).length, MODEL_LOOKUP.maxReads);
});

void test('a free-only key finds the free offer of a configured model by its own name', async (t) => {
  const index = await gapIndex(t);
  await index.seller(MODEL, PRICE, 'q4').list();
  const seller = index.seller(MODEL, FREE, 'q4');
  await seller.list();
  await seller.renew();
  const selection = { modelId: MODEL, variant: null, quantization: 'q4' };
  const buyer = await gapBuyer(t, undefined, [
    { id: MODEL, aliases: ['mine'], selection, maxTokens: 32 },
  ]);
  const key = await buyer.freeKey();
  assert.equal((await buyer.ask('mine', key)).status, 200);
  assert.equal((await buyer.ask(MODEL, key)).status, 200);
});
