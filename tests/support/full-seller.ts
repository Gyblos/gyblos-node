import type { TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { bounded } from '@gyblos/node/operation';
import { startSellerSessionHost } from '@gyblos/node/seller-session-directory';
import {
  BATCH_CHANNEL,
  BATCH_METHODS,
  batchFail,
  parseBatchChannelRequest,
} from '@gyblos/protocol/batch-channel';
import type {
  SessionBill,
  SessionVoucher,
} from '@gyblos/protocol/payment-session';
import {
  SESSION_BLOCK_KINDS,
  SESSION_BLOCKS,
  type SessionBlockApproval,
  type SessionBlockIntent,
} from '@gyblos/protocol/session-blocks';
import { createBatchChannelClient } from '@gyblos/transport-iroh/batch-client';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { batchDeferred } from './batch-deferred';
import { batchOfferFixture } from './batch-iroh-offer';
import { sessionRig } from './batch-session';
import { endpoint, within } from './native-fixture';
import { until } from './rpc-route';
import { singleBuyerRegistry } from './single-buyer-registry';

const ALPNS = [
  BATCH_CHANNEL.alpn,
  SESSION_BLOCKS.alpn,
  SESSION_BLOCKS.windowAlpn,
];
const wireId = (index: number) => String(index).padStart(32, '0');

export const blockApproval = (
  intent: SessionBlockIntent,
  voucher: SessionVoucher,
): SessionBlockApproval => ({
  version: SESSION_BLOCKS.version,
  kind: SESSION_BLOCK_KINDS.APPROVAL,
  channelId: voucher.channelId,
  requestId: intent.bill.requestId,
  requestDigest: intent.bill.requestDigest,
  index: intent.index,
  blockDigest: intent.digest,
  voucher,
});

async function openChannel(buyerNodeId: string, sellerNodeId: string) {
  const rig = await sessionRig({ buyerNodeId, sellerNodeId });
  let chainReads = 0;
  const { facilitator } = rig.sellerOptions;
  rig.sellerOptions.facilitator = async (...args) => {
    const real = await facilitator(...args);
    return {
      ...real,
      verify: (...checked) => {
        chainReads++;
        return real.verify(...checked);
      },
    };
  };
  await rig.restart();
  await rig.open();
  return { rig, chainReads: () => chainReads };
}

export async function fullSeller(t: TestContext, strangers = 0) {
  const seller = await endpoint(undefined, ALPNS);
  const sellerNodeId = seller.id().toString();
  const connect = async (blocks = false) => {
    const peer = await endpoint(undefined, ALPNS);
    const client = createBatchChannelClient(peer, seller.addr(), sellerNodeId, {
      now: () => 1_800_000_000_000,
      blocks,
    });
    return { id: peer.id().toString(), peer, client };
  };
  const buyer = await connect();
  const { rig, chainReads } = await openChannel(buyer.id, sellerNodeId);
  const offers = await batchOfferFixture(rig.terms, rig.owner, rig.now);
  const inspect = async () => ({
    terms: rig.terms,
    snapshot: rig.seller().snapshot(),
    pending: false,
    recoverable: false,
    lastActivity: 0,
  });
  const host = await startSellerSessionHost({
    registry: singleBuyerRegistry(buyer.id, {
      inspect,
      create: async () => rig.seller(),
    }),
    description: rig.terms,
    owner: rig.terms.owner,
    nodeId: sellerNodeId,
    now: rig.now,
    blockWindow: 2,
    offers: () => [offers.live],
  });
  const holders: (typeof buyer)[] = [];
  for (let turn = 0; turn < TRANSPORT_LIMITS.maxConcurrent; turn++)
    holders.push(await connect());
  const others: (typeof buyer)[] = [];
  for (let index = 0; index < strangers; index++) others.push(await connect());
  const free = batchDeferred<void>();
  const holdsTurn = (peer: string) => holders.some(({ id }) => id === peer);
  let held = 0;
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    {
      ...TRANSPORT_LIMITS,
      maxConnections: 16,
      maxPendingConnections: 16,
      maxPendingPerSource: 16,
    },
    undefined,
    {
      ...host.service,
      sessionWindow: (peer, channelId) =>
        holdsTurn(peer) ? false : host.service.sessionWindow?.(peer, channelId),
      async exchange(request, peer, signal, ...tail) {
        if (!holdsTurn(peer))
          return host.service.exchange(request, peer, signal, ...tail);
        held++;
        await bounded(free.promise, signal);
        return batchFail();
      },
    },
  );
  const recover = (windowPrepare: boolean) =>
    createBatchChannelClient(buyer.peer, seller.addr(), sellerNodeId, {
      now: rig.now,
      blocks: true,
      windowPrepare,
    });
  const recovering = recover(false);
  const multiplexed = recover(true);
  t.after(async () => {
    free.resolve();
    await recovering.close();
    await multiplexed.close();
    for (const { client, peer } of [buyer, ...holders, ...others]) {
      await client.close();
      await peer.close();
    }
    await server.close();
    await host.close();
    await rig.dispose();
  });
  let calls = 0;
  const approving =
    ({ client }: typeof buyer) =>
    (bill: SessionBill, voucher: SessionVoucher) =>
      within(
        client.exchange(
          parseBatchChannelRequest({
            version: BATCH_CHANNEL.version,
            requestId: wireId(++calls),
            method: BATCH_METHODS.APPROVE,
            params: { bill, voucher },
          }),
        ),
      );
  const visit = ({ client }: typeof buyer) =>
    client.exchange(
      parseBatchChannelRequest({
        version: BATCH_CHANNEL.version,
        requestId: wireId(++calls),
        method: BATCH_METHODS.SNAPSHOT,
        params: { channelId: rig.seller().snapshot().channelId },
      }),
    );
  for (const other of others) await within(visit(other)).catch(() => undefined);
  return {
    rig,
    chainReads,
    approve: approving(buyer),
    resume: (approval: SessionBlockApproval) =>
      within(recovering.resumeBlock(approval)),
    resumeWindow: (approval: SessionBlockApproval) =>
      within(multiplexed.resumeBlock(approval)),
    strangers: others.map(approving),
    async fill() {
      for (const [index, holder] of holders.entries()) {
        void visit(holder).catch(() => undefined);
        await until(() => held > index);
      }
    },
  };
}
