import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import type { ClientHttp2Session } from 'node:http2';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { BATCH_CHANNEL, BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import type { BuyerEndpoint, PeerAddress } from '@gyblos/protocol/peer';
import { createHttpsBuyer } from '@gyblos/transport-https';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';

import { peerIdentity, peerPair } from './https-peer';
import { multisellerSession } from './multiseller-session';

type Native = typeof import('./native-fixture').endpoint;
type Rig = Awaited<ReturnType<typeof multisellerSession>>;
const protocols = [BATCH_CHANNEL.alpn];

export async function peer(
  cleanup: AsyncDisposableStack,
  seed = randomBytes(32),
  alpns: readonly string[] = protocols,
) {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-https-recovery-'));
  cleanup.defer(() => rm(home, { recursive: true, force: true }));
  const pair = await peerPair(home, alpns, seed);
  cleanup.defer(pair.close);
  return pair;
}

function outage() {
  const sessions = new Set<ClientHttp2Session>();
  let online = true;
  return {
    track(session: ClientHttp2Session) {
      sessions.add(session);
      session.once('close', () => sessions.delete(session));
      return session;
    },
    reachable: () => online,
    cut() {
      assert.ok(sessions.size > 0);
      online = false;
      for (const session of sessions) session.destroy();
    },
    restore() {
      online = true;
    },
  };
}

type Receipts = Parameters<typeof createSellerBatchSession>[0]['receipts'];
function service(rig: Rig, index: number, receipts?: Receipts) {
  const row = rig.rigs[index]!;
  return createSellerBatchSession({
    session: row.seller(),
    blockTargetTokens: 2,
    receipts,
    terms: row.terms,
    offers: () => [rig.offers[index]!.live],
    now: row.now,
  });
}

export function primary(rig: Rig, cut: () => void, receipts?: Receipts) {
  let current = service(rig, 0, receipts);
  let loseAck = false;
  let attempts = 0;
  let executions = 0;
  let snapshots = 0;
  const signatures = new Set<string>();
  let drained = Promise.resolve();
  const transport: BatchChannelService = {
    blockWindow: current.blockWindow,
    resumeBlock(approval, peer, signal) {
      attempts++;
      signatures.add(approval.voucher.signature);
      return current.resumeBlock!(approval, peer, signal);
    },
    async exchange(...args) {
      const blocks = args[4];
      if (blocks)
        args[4] = (checkpoint, accept, acknowledged) =>
          blocks(
            checkpoint,
            async (voucher) => {
              await accept(voucher);
              attempts++;
              signatures.add(voucher.signature);
              if (loseAck) {
                loseAck = false;
                cut();
              }
            },
            acknowledged,
          );
      const [request] = args;
      const reply = current.exchange(...args);
      drained = reply.then(
        () => undefined,
        () => undefined,
      );
      if (request.method === BATCH_METHODS.EXECUTE) executions++;
      const result = await reply;
      if (request.method === BATCH_METHODS.SNAPSHOT) snapshots++;
      if (request.method === BATCH_METHODS.APPROVE) {
        attempts++;
        signatures.add(request.params.voucher.signature);
        if (loseAck) {
          loseAck = false;
          cut();
        }
      }
      return result;
    },
  };
  return {
    transport,
    loseAck() {
      loseAck = true;
    },
    counts: () => ({ executions, attempts, approvals: signatures.size }),
    snapshots: () => snapshots,
    async restart() {
      await drained;
      await rig.a.restart();
      current = service(rig, 0, receipts);
    },
  };
}

async function network(cleanup: AsyncDisposableStack, bind?: Native) {
  const sellerKey = randomBytes(32);
  const buyerKey = randomBytes(32);
  const first = await peer(cleanup, sellerKey);
  const second = await peer(cleanup);
  const identity = await peerIdentity(buyerKey);
  const link = outage();
  const firstClient = createHttpsBuyer(identity, (origin, options) => {
    if (!link.reachable()) throw new Error('Synthetic seller outage');
    return link.track(first.dial(origin, options));
  });
  const secondClient = createHttpsBuyer(identity, second.dial);
  cleanup.defer(() => firstClient.close());
  cleanup.defer(() => secondClient.close());
  const seller = await bind?.([...sellerKey], protocols);
  if (seller) cleanup.defer(() => seller.close());
  const native: BuyerEndpoint | undefined = await bind?.(
    [...buyerKey],
    protocols,
  );
  if (native) cleanup.defer(() => native.close());
  const firstId = first.seller.nodeId;
  const secondId = second.seller.nodeId;
  const rig = await multisellerSession({
    buyerNodeId: identity.nodeId,
    sellers: [firstId, secondId],
  });
  for (const row of rig.rigs)
    cleanup.defer(() => rm(row.root, { recursive: true, force: true }));
  cleanup.defer(rig.close);
  const observed = primary(rig, link.cut);
  const limits = { transport: TRANSPORT_LIMITS, maxFreeBuyers: 1 };
  const main = serveSellerTransport(
    seller ? [seller, first.server] : first.server,
    { free: undefined, batchSessions: observed.transport },
    { relayOnly: false, limits },
  );
  cleanup.defer(main.close);
  const other = serveSellerTransport(
    second.server,
    { free: undefined, batchSessions: service(rig, 1) },
    { relayOnly: false, limits },
  );
  cleanup.defer(other.close);
  let alternate = false;
  let nativeDials = 0;
  const endpoint = {
    id: () => identity.nodeId,
    connect(target: PeerAddress, alpn: number[]) {
      if (target.id().toString() === secondId)
        return secondClient.connect(target, alpn);
      assert.equal(target.id().toString(), firstId);
      if (alternate && native) {
        nativeDials++;
        return native.connect(target, alpn);
      }
      return firstClient.connect(target, alpn);
    },
  };
  const destination = (terms: typeof rig.a.terms) =>
    terms.sellerNodeId === secondId
      ? second.destination
      : alternate && seller
        ? seller.addr()
        : first.destination;
  return {
    rig,
    firstId,
    secondId,
    observed,
    endpoint,
    destination,
    cut: link.cut,
    nativeDials: () => nativeDials,
    restore() {
      if (seller) alternate = true;
      else link.restore();
    },
  };
}

export async function httpsRecovery(t: TestContext, bind?: Native) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  t.mock.method(globalThis, 'fetch', async () =>
    assert.fail('External RPC forbidden'),
  );
  const net = await network(cleanup, bind);
  const { rig, firstId, secondId, observed } = net;
  t.mock.method(Date, 'now', rig.a.now);
  const make = () =>
    createBuyerSessionPool({
      ...rig.options,
      endpoint: net.endpoint,
      destination: net.destination,
    });
  let buyer = make();
  cleanup.defer(() => buyer.close());
  const ask = async (
    index: number,
    id: number,
    onDelta?: (text: string) => Promise<void>,
  ) => {
    const offer = rig.offers[index]!;
    const input = {
      ...offer.input,
      messages: [{ role: FREE_CHAT_ROLES.USER, content: 'synthetic-' + id }],
    };
    return buyer.execute(await offer.quote(id), input, t.signal, onDelta);
  };
  return {
    ...net,
    buyer: () => buyer,
    ask,
    primaryRow: async () =>
      (await rig.options.inspect()).find(
        (row) => row.terms.sellerNodeId === firstId,
      ),
    async restart() {
      await buyer.close();
      await observed.restart();
      net.restore();
      buyer = make();
    },
    async settleFirst() {
      const row = await buyer.closeChannel(firstId, t.signal);
      return row.settlement;
    },
    async checkOther() {
      assert.equal(await buyer.unresolved(secondId), false);
      assert.equal((await ask(1, 9)).approval.approvedAtomic, '40');
      assert.equal(rig.offers[1]!.generations(), 1);
      assert.deepEqual(rig.b.calls, ['deposit']);
      assert.deepEqual(await buyer.doubtful(), [firstId]);
    },
  };
}
