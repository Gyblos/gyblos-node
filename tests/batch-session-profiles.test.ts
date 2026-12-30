import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchFail,
  buildBatchExecutionRequest,
} from '@gyblos/protocol/batch-channel';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchOfferFixture } from './support/batch-iroh-offer';
import { sessionRig } from './support/batch-session';
import { blockApproval } from './support/full-seller';
import { endpoint, within } from './support/native-fixture';
import { NATIVE_TEST_OPTIONS } from './support/native-runtime';
import { blockIntent } from './support/session-block-intent';

const profiles = [
  BATCH_CHANNEL.alpn,
  SESSION_BLOCKS.alpn,
  SESSION_BLOCKS.windowAlpn,
];
const header = { version: BATCH_CHANNEL.version, requestId: 'ab'.repeat(16) };
const mismatch = { code: SESSION_CODES.BINDING, remote: true, sent: true };

async function mixed(t: TestContext, service: BatchChannelService) {
  const seller = await endpoint(undefined, profiles);
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    service,
  );
  t.after(() => server.close());
  const buyer = await endpoint(undefined, profiles);
  t.after(() => buyer.close());
  const rig = await sessionRig({
    buyerNodeId: buyer.id().toString(),
    sellerNodeId: seller.id().toString(),
  });
  t.after(rig.dispose);
  const connect = (alpn: string) => {
    const client = createBatchChannelClient(
      buyer,
      seller.addr(),
      rig.terms.sellerNodeId,
      {
        blocks: alpn !== BATCH_CHANNEL.alpn,
        windowPrepare: alpn === SESSION_BLOCKS.windowAlpn,
        now: rig.now,
      },
    );
    t.after(async () => {
      await client.close();
      await client.settled();
    });
    return client;
  };
  return { rig, connect };
}

void test(
  'one native seller keeps each signed quote on its negotiated session protocol',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    const accepted: boolean[] = [];
    let funded = 0;
    const { rig, connect } = await mixed(t, {
      blockWindow: 2,
      sessionWindow: () => undefined,
      fundedWindow: () => {
        funded++;
        return undefined;
      },
      async exchange(request, _peer, _signal, _delta, _blocks, blockMode) {
        if (request.method !== BATCH_METHODS.PREPARE)
          return batchFail(SESSION_CODES.CLOSED);
        accepted.push(Boolean(blockMode));
        return { terms: rig.terms };
      },
    });
    const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
    const serial = await offers.quote(1);
    const window = await offers.quote(2, { blockWindow: 8 });
    for (const alpn of profiles) {
      const client = connect(alpn);
      const modern = alpn === SESSION_BLOCKS.windowAlpn;
      const prepare = { ...header, method: BATCH_METHODS.PREPARE };
      await within(
        client.exchange({
          ...prepare,
          params: { quote: modern ? window : serial },
        }),
      );
      const quote = modern ? serial : window;
      await assert.rejects(
        within(client.exchange({ ...prepare, params: { quote } })),
        mismatch,
      );
      await assert.rejects(
        within(
          client.exchange({
            ...header,
            method: BATCH_METHODS.OPEN,
            params: { quote, payload: 'synthetic' },
          }),
        ),
        mismatch,
      );
      if (alpn === BATCH_CHANNEL.alpn)
        await assert.rejects(
          within(
            client.exchange({
              ...header,
              method: BATCH_METHODS.EXECUTE,
              params: buildBatchExecutionRequest(
                '1'.repeat(32),
                quote,
                offers.input,
              ),
            }),
          ),
          mismatch,
        );
      assert.equal(funded > 0, modern);
    }
    assert.deepEqual(accepted, [false, true, true]);
  },
);

void test(
  'a single-profile seller never opens the other protocol even if the endpoint accepts it',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    let reached = false;
    for (const blockWindow of [undefined, 2]) {
      const { rig, connect } = await mixed(t, {
        blockWindow,
        async exchange() {
          reached = true;
          return { terms: rig.terms };
        },
      });
      const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
      const quote = await offers.quote(
        1,
        blockWindow ? {} : { blockWindow: 2 },
      );
      const client = connect(
        blockWindow ? SESSION_BLOCKS.alpn : SESSION_BLOCKS.windowAlpn,
      );
      await assert.rejects(
        within(
          client.exchange({
            ...header,
            method: BATCH_METHODS.PREPARE,
            params: { quote },
          }),
        ),
      );
    }
    assert.equal(reached, false);
  },
);

void test(
  'quote-free native management and block recovery require the saved peer and channel profile',
  NATIVE_TEST_OPTIONS,
  async (t) => {
    let saved: boolean | undefined;
    let reached = 0;
    const { rig, connect } = await mixed(t, {
      blockWindow: 2,
      sessionWindow: async (peer, channelId) =>
        peer === rig.terms.buyerNodeId &&
        channelId === rig.buyer.snapshot().channelId
          ? saved
          : undefined,
      async exchange() {
        reached++;
        return batchFail(SESSION_CODES.CLOSED);
      },
      async resumeBlock() {
        reached++;
        return batchFail(SESSION_CODES.CLOSED);
      },
    });
    await rig.open();
    const { bill, voucher } = await rig.serve(1, '10');
    const approval = blockApproval(
      blockIntent(rig.request(1), 0, '10'),
      voucher,
    );
    for (const alpn of profiles) {
      const client = connect(alpn);
      saved = alpn !== SESSION_BLOCKS.windowAlpn;
      const params = { channelId: voucher.channelId };
      for (const method of [BATCH_METHODS.SNAPSHOT, BATCH_METHODS.CLOSE])
        await assert.rejects(
          within(client.exchange({ ...header, method, params })),
          mismatch,
        );
      await assert.rejects(
        within(
          client.exchange({
            ...header,
            method: BATCH_METHODS.APPROVE,
            params: { bill, voucher },
          }),
        ),
        mismatch,
      );
      if (alpn !== BATCH_CHANNEL.alpn)
        await assert.rejects(within(client.resumeBlock(approval)), mismatch);
      saved = undefined;
      await assert.rejects(
        within(
          client.exchange({
            ...header,
            method: BATCH_METHODS.SNAPSHOT,
            params,
          }),
        ),
        mismatch,
      );
      saved = alpn === SESSION_BLOCKS.windowAlpn;
      await assert.rejects(
        within(
          client.exchange({
            ...header,
            method: BATCH_METHODS.SNAPSHOT,
            params,
          }),
        ),
        { code: SESSION_CODES.CLOSED, remote: true },
      );
    }
    assert.equal(reached, 3);
  },
);
