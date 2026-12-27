// Deterministic Iroh client failures prove identity, transmission uncertainty and late cleanup.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import {
  BatchClientError,
  createBatchChannelClient,
  type BatchConnection,
  type BatchEndpoint,
} from '@gyblos/transport-iroh/batch-client';

import { batchDeferred } from './support/batch-deferred';
import { batchQuote } from './support/batch-quote';

const seller = '34'.repeat(32);
const destination = {
  id: () => ({ toString: () => seller }),
  relayUrl: () => null,
};
const request: BatchChannelRequest = {
  version: BATCH_CHANNEL.version,
  requestId: '12'.repeat(16),
  method: BATCH_METHODS.SNAPSHOT,
  params: { channelId: '11111111111111111111111111111111' },
};
function fixture() {
  const closed = batchDeferred<void>();
  let closes = 0;
  let writes = 0;
  let connects = 0;
  let streams = 0;
  const connection: BatchConnection = {
    remoteId: destination.id,
    paths: () => [],
    closed: () => closed.promise,
    close() {
      closes++;
      closed.resolve();
    },
    async openBi() {
      streams++;
      return {
        recv: {
          async readExact() {
            return [];
          },
          async read() {
            return [];
          },
        },
        send: {
          async writeAll() {
            writes++;
            throw new Error('Synthetic partial write');
          },
          async finish() {},
        },
      };
    },
  };
  const endpoint: BatchEndpoint<typeof destination> = {
    id: () => ({ toString: () => '56'.repeat(32) }),
    async connect() {
      connects++;
      return connection;
    },
  };
  return {
    endpoint,
    connection,
    closes: () => closes,
    writes: () => writes,
    connects: () => connects,
    streams: () => streams,
  };
}
void test('restored destinations resolve only at dial time and never replay a partial write', async () => {
  const f = fixture();
  let reads = 0;
  const client = createBatchChannelClient(
    f.endpoint,
    async (signal) => {
      signal.throwIfAborted();
      reads++;
      return destination;
    },
    seller,
  );
  assert.equal(reads, 0);
  await assert.rejects(
    client.exchange(request),
    (error) => error instanceof BatchClientError && error.sent,
  );
  await client.close();
  await client.settled();
  assert.equal(reads, 1);
  assert.equal(f.connects(), 1);
  assert.equal(f.writes(), 1);
});
void test('batch client marks a failed first write as possibly sent and never retries', async () => {
  const f = fixture();
  const client = createBatchChannelClient(f.endpoint, destination, seller);
  await assert.rejects(
    client.exchange(request),
    (error) =>
      error instanceof BatchClientError &&
      error.sent &&
      error.code === PAID_EXECUTION_CODES.INTERNAL,
  );
  await client.close();
  await client.settled();
  assert.equal(f.connects(), 1);
  assert.equal(f.streams(), 1);
  assert.equal(f.writes(), 1);
});
void test('batch client wraps malformed requests with sent false before opening a connection', async () => {
  const f = fixture();
  const client = createBatchChannelClient(f.endpoint, destination, seller);
  await assert.rejects(
    client.exchange({ ...request, unknown: true }),
    (error) =>
      error instanceof BatchClientError &&
      !error.sent &&
      error.code === SESSION_CODES.INVALID,
  );
  assert.equal(f.connects(), 0);
  await client.close();
  await client.settled();
});
void test('batch client rejects the authenticated wrong seller and closes the connection before writing', async () => {
  const f = fixture();
  f.connection.remoteId = () => ({ toString: () => '78'.repeat(32) });
  const client = createBatchChannelClient(f.endpoint, destination, seller);
  await assert.rejects(
    client.exchange(request),
    (error) =>
      error instanceof BatchClientError &&
      !error.sent &&
      error.code === PAID_EXECUTION_CODES.PEER,
  );
  await client.close();
  await client.settled();
  assert.equal(f.closes(), 1);
  assert.equal(f.writes(), 0);
  assert.equal(f.streams(), 0);
});
void test('a cancelled late connection is closed without sending or publishing a result', async () => {
  const f = fixture();
  const connected = batchDeferred<BatchConnection>();
  const started = batchDeferred<void>();
  f.endpoint.connect = async () => {
    started.resolve();
    return connected.promise;
  };
  const client = createBatchChannelClient(f.endpoint, destination, seller);
  const controller = new AbortController();
  const rejected = assert.rejects(
    client.exchange(request, controller.signal),
    (error) =>
      error instanceof BatchClientError &&
      !error.sent &&
      error.code === PAID_EXECUTION_CODES.CANCELLED,
  );
  await started.promise;
  controller.abort();
  await rejected;
  connected.resolve(f.connection);
  await client.settled();
  assert.equal(f.closes(), 1);
  assert.equal(f.writes(), 0);
  await client.close();
});
void test('batch client refuses a quote that expired while opening the stream before any write', async () => {
  const f = fixture();
  const source = await batchQuote();
  let now = source.now();
  const open = f.connection.openBi.bind(f.connection);
  f.connection.openBi = async () => {
    now = source.quote.offer.expiresAt;
    return open();
  };
  const client = createBatchChannelClient(f.endpoint, destination, seller, {
    now: () => now,
  });
  const opening: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: '12'.repeat(16),
    method: BATCH_METHODS.OPEN,
    params: { payload: 'synthetic opaque opening', quote: source.quote },
  };
  await assert.rejects(
    client.exchange(opening),
    (error) =>
      error instanceof BatchClientError &&
      !error.sent &&
      error.code === PAID_EXECUTION_CODES.EXPIRED,
  );
  assert.equal(f.writes(), 0);
  await client.close();
  await client.settled();
});

void test('batch PREPARE refuses expiry during stream opening before any write', async () => {
  const f = fixture();
  const source = await batchQuote();
  let now = source.now();
  const open = f.connection.openBi.bind(f.connection);
  f.connection.openBi = async () => {
    now = source.quote.offer.expiresAt;
    return open();
  };
  const client = createBatchChannelClient(f.endpoint, destination, seller, {
    now: () => now,
  });
  await assert.rejects(
    client.exchange({
      version: BATCH_CHANNEL.version,
      requestId: '12'.repeat(16),
      method: BATCH_METHODS.PREPARE,
      params: { quote: source.quote },
    }),
    (error) =>
      error instanceof BatchClientError &&
      !error.sent &&
      error.code === PAID_EXECUTION_CODES.EXPIRED,
  );
  assert.equal(f.writes(), 0);
  await client.close();
  await client.settled();
});

// A seller that already sent the deposit may take up to its opening window to confirm the channel, longer
// than ordinary operations; the buyer waits for OPEN that long instead of dropping the connection.
function silentSeller() {
  const f = fixture();
  // Reads wait until the connection closes, then fail, as Iroh streams do.
  const closed = () =>
    f.connection.closed().then(() => {
      throw new Error('Synthetic closed connection');
    });
  f.connection.openBi = async () => ({
    recv: { readExact: closed, read: closed },
    send: { async writeAll() {}, async finish() {} },
  });
  return f;
}
async function elapsed(run: () => Promise<unknown>) {
  const start = performance.now();
  await assert.rejects(run());
  return performance.now() - start;
}

void test('batch OPEN waits for its own opening deadline, longer than other operations', async () => {
  const operationMs = 20;
  const openMs = 200;
  const source = await batchQuote();
  const exchange = async (method: string, params: unknown) => {
    const client = createBatchChannelClient(
      silentSeller().endpoint,
      destination,
      seller,
      { operationMs, openMs, now: source.now },
    );
    try {
      return await elapsed(() =>
        client.exchange({
          version: BATCH_CHANNEL.version,
          requestId: '12'.repeat(16),
          method,
          params,
        } as BatchChannelRequest),
      );
    } finally {
      await client.close();
      await client.settled();
    }
  };
  const channelId = '11111111111111111111111111111111';
  assert.ok((await exchange(BATCH_METHODS.SNAPSHOT, { channelId })) < openMs);
  assert.ok(
    (await exchange(BATCH_METHODS.OPEN, {
      payload: 'x'.repeat(8),
      quote: source.quote,
    })) >=
      openMs - 5,
  );
});

void test('batch CLOSE gives up at the operation deadline unless its caller asks for longer', async () => {
  const operationMs = 20;
  const closeMs = 200;
  const close = async (deadlineMs?: number) => {
    const client = createBatchChannelClient(
      silentSeller().endpoint,
      destination,
      seller,
      { operationMs },
    );
    try {
      return await elapsed(() =>
        client.exchange(
          {
            version: BATCH_CHANNEL.version,
            requestId: '12'.repeat(16),
            method: BATCH_METHODS.CLOSE,
            params: { channelId: '11111111111111111111111111111111' },
          } as BatchChannelRequest,
          AbortSignal.timeout(1000),
          undefined,
          undefined,
          deadlineMs,
        ),
      );
    } finally {
      await client.close();
      await client.settled();
    }
  };
  assert.ok((await close()) < closeMs);
  assert.ok((await close(closeMs)) >= closeMs - 5);
});

void test('the default OPEN deadline covers the seller opening window', () => {
  const { operationMs, openingConfirmMs, openMs } = BATCH_SESSION_DEFAULTS;
  // Verify the first deposit, observe, settle and verify the voucher, each bounded by operationMs, plus
  // the confirmation window (packages/payments-upto/src/batch-session-seller.ts openSeller).
  assert.ok(openMs > 4 * operationMs + openingConfirmMs);
});

void test('batch client refuses to release a connection while an operation is in flight', async () => {
  const f = silentSeller();
  const client = createBatchChannelClient(f.endpoint, destination, seller, {
    operationMs: 50,
  });
  const running = client.exchange(request);
  await new Promise((resolve) => setImmediate(resolve));
  assert.throws(
    () => client.release(),
    (error) =>
      error instanceof Error &&
      (error as { code?: string }).code === SESSION_CODES.BUSY,
  );
  await assert.rejects(running);
  client.release();
  await client.close();
  await client.settled();
});

void test('batch client fires beforeDispatch on an OPEN write before transmitting bytes', async () => {
  const f = fixture();
  const source = await batchQuote();
  const seen: BatchChannelRequest[] = [];
  let writesWhenSeen = -1;
  const client = createBatchChannelClient(f.endpoint, destination, seller, {
    now: source.now,
    beforeDispatch: (request) => {
      seen.push(request);
      writesWhenSeen = f.writes();
    },
  });
  const opening: BatchChannelRequest = {
    version: BATCH_CHANNEL.version,
    requestId: '13'.repeat(16),
    method: BATCH_METHODS.OPEN,
    params: { payload: 'synthetic opaque opening', quote: source.quote },
  };
  await assert.rejects(client.exchange(opening));
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.method, BATCH_METHODS.OPEN);
  assert.equal(writesWhenSeen, 0);
  assert.equal(f.writes(), 1);
  await client.close();
  await client.settled();
});
