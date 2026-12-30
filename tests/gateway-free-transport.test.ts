import assert from 'node:assert/strict';
import files, { type FileHandle } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { receiptPathsIn } from '@gyblos/config';
import { buyer } from '@gyblos/gateway/host';
import { RECEIPT_WORK } from '@gyblos/node/constants';
import { listReceipts } from '@gyblos/node/receipts';
import { P2P_ROLES, RECEIPT_OUTCOMES } from '@gyblos/protocol/constants';
import { verifyReceipt } from '@gyblos/protocol/receipt';

import { batchDeferred } from './support/batch-deferred';
import { sampleChat } from './support/gateway';
import { sellerTransport } from './support/gateway-seller-transport';
import { NATIVE_CAPABILITY, waitFor } from './support/native-runtime';
import { within } from './support/test-deadline';

function slowReceiptFlush(t: TestContext) {
  const { state } = receiptPathsIn(process.env, P2P_ROLES.SELLER);
  const open = files.open;
  let flushes = 0;
  t.mock.method(files, 'open', async (...args: Parameters<typeof open>) => {
    const file: FileHandle = await open(...args);
    if (
      String(args[0]).startsWith(state + '.') &&
      String(args[0]).endsWith('.tmp')
    ) {
      const sync = file.sync.bind(file);
      file.sync = async () => {
        flushes++;
        await delay(RECEIPT_WORK.buyerMs / 3);
        await sync();
      };
    }
    return file;
  });
  syncBuiltinESMExports();
  return () => flushes;
}

async function readStream(
  result: Response,
  answer: string,
  release: () => void,
) {
  assert.equal(result.status, 200);
  assert.match(result.headers.get('content-type') ?? '', /^text\/event-stream/);
  const reader = result.body!.getReader();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += Buffer.from(value).toString();
    if (text.includes(answer) && !text.includes('[DONE]')) release();
  }
  assert.ok(text.includes(answer));
  assert.ok(text.includes('[DONE]'));
  return text;
}

for (const mode of ['https', 'both'] as const)
  for (const engine of ['openai', 'ollama'] as const)
    void test(
      'hosted free buyer verifies the signed catalog and streams ' +
        engine +
        ' over HTTPS with ' +
        mode +
        ' seller listeners',
      { skip: mode === 'https' ? false : NATIVE_CAPABILITY.transportSkip },
      async (t) => {
        const pause = batchDeferred<void>();
        const { model, target, clean, verifyTransport, generationCount, node } =
          await sellerTransport(t, mode, engine, 'free', pause.promise);
        const flushes = engine === 'ollama' ? slowReceiptFlush(t) : undefined;
        const targetOffer = {
          node: target.nodeId,
          id: model.modelId,
          variant: null,
          quantization: model.quantization,
        };
        const service = await buyer('42', [targetOffer], false);
        clean.defer(service.close);
        const signal = new AbortController().signal;
        const catalog = await service.run('models', {}, signal);
        assert.deepEqual(await catalog.json(), {
          models: [{ id: model.modelId, trial: false }],
        });
        assert.equal(generationCount(), 0);
        try {
          const stream = service
            .run(
              'chat',
              {
                ...sampleChat,
                model: model.modelId,
                max_tokens: 16,
                stream: true,
              },
              signal,
            )
            .then((response) =>
              readStream(response, model.answer, pause.resolve),
            );
          const data = await within(stream, 15000);
          if (engine === 'openai') assert.ok(data.includes('second fragment'));
        } finally {
          pause.resolve();
        }
        assert.equal(generationCount(), 1);
        await waitFor(
          () => {
            const state = node.health().receipts;
            return !!state && state.saved + state.failed + state.dropped > 0;
          },
          15000,
          'seller receipt',
        );
        if (flushes) assert.equal(flushes(), 1);
        const counters = node.health().receipts;
        assert.ok(counters);
        const { saved: count, failed, dropped } = counters;
        assert.deepEqual(
          { count, failed, dropped },
          { count: 1, failed: 0, dropped: 0 },
        );
        const saved = await listReceipts({
          environment: process.env,
          role: P2P_ROLES.SELLER,
          nodeId: target.nodeId,
        });
        assert.equal(saved.length, 1);
        const { seller } = await verifyReceipt(saved[0]!.receipt);
        assert.equal(seller.record.sellerNodeId, target.nodeId);
        assert.equal(seller.record.engineKind, engine);
        assert.equal(seller.record.amountAtomic, '0');
        assert.equal(seller.record.streaming, true);
        assert.equal(seller.record.outcome, RECEIPT_OUTCOMES.COMPLETED);
        verifyTransport();
      },
    );
