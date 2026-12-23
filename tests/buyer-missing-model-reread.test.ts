import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

import { createCatalogRoutes } from '@gyblos/buyer/catalog-routes';
import { CATALOG_ROUTES } from '@gyblos/buyer/constants';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { CATALOG_STATE } from '@gyblos/node/catalog-model';
import { ENGINE_DONE_REASONS, MODEL_IDS } from '@gyblos/protocol/constants';

import { OPERATOR_TOKEN, operatorFetch } from './support/buyer-http-auth';
import { announced, catalog } from './support/catalog-routes-fixtures';

const ALWAYS = MODEL_IDS.GEMMA_4_26B;
const HIDDEN = MODEL_IDS.LLAMA_3_3_70B;
const LISTED = 'listed';
const ABSENT = 'absent';
const FAILED = 'failed';
type Reading = typeof LISTED | typeof ABSENT | typeof FAILED;

async function endpoint(context: TestContext, readings: readonly Reading[]) {
  let clock = 0;
  let reads = 0;
  const executed: string[] = [];
  const catalogRoutes = createCatalogRoutes({
    read: async () => {
      const reading = readings[reads++] ?? readings.at(-1);
      if (reading === FAILED)
        return { ...catalog([]), state: CATALOG_STATE.ERROR };
      return catalog([
        announced(ALWAYS),
        ...(reading === LISTED ? [announced(HIDDEN)] : []),
      ]);
    },
    now: () => clock,
    maxTokens: 64,
  });
  const server = await startFreeBuyerHttp(
    async (_input, _signal, _progress, model) => {
      executed.push(model?.selection.modelId ?? '');
      return {
        text: 'ok',
        usage: { inputTokens: 3, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: { modelId: ALWAYS, variant: null, quantization: null },
      maxTokens: 64,
      catalogRoutes,
    },
    { port: 0, token: OPERATOR_TOKEN },
  );
  context.after(() => server.close());
  return {
    executed,
    reads: () => reads,
    at(ms: number) {
      clock = ms;
    },
    async ask(model: string | undefined) {
      const response = await operatorFetch(server.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });
      await response.arrayBuffer();
      return response.status;
    },
  };
}

void test('a model missing from one reading of the list is answered once a later reading has it', async (t) => {
  const buyer = await endpoint(t, [LISTED, ABSENT, LISTED]);
  assert.equal(await buyer.ask(HIDDEN), 200);
  buyer.at(CATALOG_ROUTES.refreshMs);
  assert.equal(await buyer.ask(ALWAYS), 200);
  buyer.at(CATALOG_ROUTES.refreshMs + CATALOG_ROUTES.rereadMs);
  assert.equal(await buyer.ask(HIDDEN), 200);
  assert.equal(buyer.reads(), 3);
  assert.deepEqual(buyer.executed, [HIDDEN, ALWAYS, HIDDEN]);
});

void test('a reading the index still keeps is not repeated, so the later one is not lost', async (t) => {
  const buyer = await endpoint(t, [ABSENT, LISTED]);
  assert.equal(await buyer.ask(HIDDEN), 404);
  buyer.at(CATALOG_ROUTES.rereadMs - 1);
  assert.equal(await buyer.ask(HIDDEN), 404);
  assert.equal(buyer.reads(), 1);
  buyer.at(CATALOG_ROUTES.rereadMs);
  assert.equal(await buyer.ask(HIDDEN), 200);
  assert.equal(buyer.reads(), 2);
});

void test('a name that no reading has costs one extra reading for each usual one', async (t) => {
  const buyer = await endpoint(t, [ABSENT]);
  for (let ms = 0; ms < 3 * CATALOG_ROUTES.refreshMs; ms += 1000) {
    buyer.at(ms);
    assert.deepEqual(
      await Promise.all([buyer.ask(HIDDEN), buyer.ask(HIDDEN)]),
      [404, 404],
    );
  }
  assert.equal(buyer.reads(), 6);
  assert.deepEqual(buyer.executed, []);
});

void test('an extra reading that still lacks the model does not delay the next usual one', async (t) => {
  const buyer = await endpoint(t, [ABSENT, ABSENT, LISTED]);
  const { refreshMs, rereadMs } = CATALOG_ROUTES;
  assert.equal(await buyer.ask(HIDDEN), 404);
  buyer.at(refreshMs - rereadMs);
  assert.equal(await buyer.ask(HIDDEN), 404);
  assert.equal(buyer.reads(), 2);
  buyer.at(refreshMs);
  assert.equal(await buyer.ask(HIDDEN), 200);
  assert.equal(buyer.reads(), 3);
});

void test('the usual reading waits for the index when an extra one was just made', async (t) => {
  const buyer = await endpoint(t, [ABSENT, ABSENT, LISTED]);
  const { refreshMs, rereadMs } = CATALOG_ROUTES;
  assert.equal(await buyer.ask(HIDDEN), 404);
  buyer.at(refreshMs - 1);
  assert.equal(await buyer.ask(HIDDEN), 404);
  buyer.at(refreshMs);
  assert.equal(await buyer.ask(HIDDEN), 404);
  assert.equal(buyer.reads(), 2);
  buyer.at(refreshMs - 1 + rereadMs);
  assert.equal(await buyer.ask(HIDDEN), 200);
  assert.equal(buyer.reads(), 3);
});

void test('requests that miss a model together share one more reading', async (t) => {
  const buyer = await endpoint(t, [ABSENT, LISTED]);
  assert.equal(await buyer.ask(ALWAYS), 200);
  buyer.at(CATALOG_ROUTES.rereadMs);
  assert.deepEqual(
    await Promise.all([buyer.ask(HIDDEN), buyer.ask(HIDDEN)]),
    [200, 200],
  );
  assert.equal(buyer.reads(), 2);
});

void test('an extra reading that fails keeps the list and the refusal', async (t) => {
  const buyer = await endpoint(t, [ABSENT, FAILED, LISTED]);
  assert.equal(await buyer.ask(ALWAYS), 200);
  buyer.at(CATALOG_ROUTES.rereadMs);
  assert.equal(await buyer.ask(HIDDEN), 404);
  assert.equal(await buyer.ask(ALWAYS), 200);
  assert.equal(buyer.reads(), 2);
  assert.deepEqual(buyer.executed, [ALWAYS, ALWAYS]);
});

void test('a request that names no model is refused without another reading', async (t) => {
  const buyer = await endpoint(t, [ABSENT]);
  assert.equal(await buyer.ask(ALWAYS), 200);
  buyer.at(CATALOG_ROUTES.rereadMs);
  assert.equal(await buyer.ask(undefined), 404);
  assert.equal(buyer.reads(), 1);
});
