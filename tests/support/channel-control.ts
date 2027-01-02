import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import type { Connection } from '@number0/iroh';

import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchChannelResponse,
  matchBatchChannelResponse,
  parseBatchChannelRequest,
  type BatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import {
  PAYMENT_SESSION,
  type PaymentSessionTerms,
  type SessionBill,
  type SessionSeller,
  type SessionVoucher,
} from '@gyblos/protocol/payment-session';

import { within } from './test-deadline';

export const CONCURRENT_ALPN = 'gyblos-lab-concurrency';

export async function channelControl(
  client: Connection,
  server: Connection,
  session: SessionSeller,
  terms: PaymentSessionTerms,
  buyerLimit: number,
  sellerLimit: number,
  expectedReserved = () => '0',
) {
  assert.equal(client.remoteId().toString(), terms.sellerNodeId);
  assert.equal(server.remoteId().toString(), terms.buyerNodeId);
  for (const conn of [client, server])
    assert.equal(Buffer.from(conn.alpn()).toString(), CONCURRENT_ALPN);
  for (const count of [buyerLimit, sellerLimit])
    assert.ok(Number.isSafeInteger(count) && count > 0 && count <= 500);
  const channelId = session.snapshot().channelId;
  const service = createSellerBatchSession({
    session,
    terms,
    offers: () => [],
    now: Date.now,
  });
  async function exchange(
    value: unknown,
    handler: (value: unknown) => Promise<unknown>,
  ) {
    const outgoing = await client.openBi();
    await outgoing.send.writeAll([...Buffer.from(JSON.stringify(value))]);
    await outgoing.send.finish();
    const incoming = await server.acceptBi();
    const bytes = await incoming.recv.readToEnd(BATCH_CHANNEL.envelopeBytes);
    const response = await handler(JSON.parse(Buffer.from(bytes).toString()));
    await incoming.send.writeAll([...Buffer.from(JSON.stringify(response))]);
    await incoming.send.finish();
    return JSON.parse(
      Buffer.from(
        await outgoing.recv.readToEnd(BATCH_CHANNEL.envelopeBytes),
      ).toString(),
    ) as unknown;
  }
  const slots = Math.min(buyerLimit, sellerLimit);
  const hello = { channelId, limit: buyerLimit };
  const agreed = await within(
    exchange(hello, async (input) => {
      assert.deepEqual(input, hello);
      return { channelId, slots };
    }),
  );
  assert.deepEqual(agreed, { channelId, slots });
  server.setMaxConcurrentBiStreams(BigInt(slots + 1));
  async function rpc(request: BatchChannelRequest) {
    const raw = await exchange(request, async (value) => {
      const parsed = parseBatchChannelRequest(value);
      assert.ok(
        parsed.method === BATCH_METHODS.APPROVE ||
          parsed.method === BATCH_METHODS.CLOSE,
      );
      const answer = await service.exchange(
        parsed,
        server.remoteId().toString(),
        AbortSignal.timeout(90000),
      );
      return batchChannelResponse(
        parsed,
        answer,
        session.snapshot().reservedAtomic,
      );
    });
    const reply = await matchBatchChannelResponse(
      raw,
      request,
      expectedReserved(),
    );
    assert.ok(reply.result);
    return reply.result;
  }
  const header = () => ({
    version: BATCH_CHANNEL.version,
    requestId: randomBytes(PAYMENT_SESSION.requestIdBytes).toString('hex'),
  });
  return {
    slots,
    async accept(bill: SessionBill, voucher: SessionVoucher) {
      const result = await within(
        rpc({
          ...header(),
          method: BATCH_METHODS.APPROVE,
          params: { bill, voucher },
        }),
        10000,
      );
      assert.ok('snapshot' in result);
      assert.equal(result.snapshot.cumulativeAtomic, bill.cumulativeAtomic);
    },
    async close() {
      const result = await within(
        rpc({
          ...header(),
          method: BATCH_METHODS.CLOSE,
          params: { channelId },
        }),
        90000,
      );
      assert.ok('settlement' in result);
      assert.equal(result.settlement.channelId, channelId);
      return result.settlement;
    },
  };
}
