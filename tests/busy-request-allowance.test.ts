import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchFail,
} from '@gyblos/protocol/batch-channel';
import { BATCH_STREAM } from '@gyblos/protocol/batch-stream';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import {
  BatchClientError,
  createBatchChannelClient,
} from '@gyblos/transport-iroh/batch-client';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchStreamFixture } from './support/batch-stream-fixture';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';

const ALLOWED = 2;

async function seller(t: TestContext) {
  const { request, value, bill } = await batchStreamFixture();
  assert.ok(request.method === BATCH_METHODS.EXECUTE);
  const { quote } = request.params;
  let full = true;
  let answered = 0;
  const service: BatchChannelService = {
    async exchange(_request, _peer, _signal, onDelta) {
      if (full) return batchFail(PAID_EXECUTION_CODES.BUSY);
      answered++;
      await onDelta?.(value.text, BATCH_STREAM.events.DELTA);
      return { value, bill };
    },
  };
  const host = await endpoint(undefined, [BATCH_CHANNEL.alpn]);
  const buyer = await endpoint(undefined, [BATCH_CHANNEL.alpn]);
  const server = serveIroh(
    host,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    {
      ...TRANSPORT_LIMITS,
      requestsPerWindow: ALLOWED,
      paidRequestsPerWindow: ALLOWED,
    },
    undefined,
    service,
  );
  const client = createBatchChannelClient(
    buyer,
    host.addr(),
    host.id().toString(),
    { now: () => quote.offer.issuedAt },
  );
  t.after(async () => {
    await client.close();
    await buyer.close();
    await server.close();
  });
  return {
    ask: () => within(client.exchange(request)),
    fill: (value: boolean) => {
      full = value;
    },
    answered: () => answered,
  };
}
const refusedWith = (code: string) => (error: unknown) =>
  error instanceof BatchClientError && error.remote && error.code === code;

void test(
  'a question that a full seller refused does not spend the questions per minute',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const f = await seller(t);
    for (let asked = 0; asked < ALLOWED + 1; asked++)
      await assert.rejects(f.ask(), refusedWith(PAID_EXECUTION_CODES.BUSY));
    f.fill(false);
    for (let asked = 0; asked < ALLOWED; asked++)
      assert.ok((await f.ask()).result);
    await assert.rejects(f.ask(), refusedWith(PAID_EXECUTION_CODES.BUSY));
    assert.equal(f.answered(), ALLOWED);
  },
);
