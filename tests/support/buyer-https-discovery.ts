import type { TestContext } from 'node:test';

import { BUYER_TRANSPORT } from '@gyblos/config/network';
import { sellerHttpsProof } from '@gyblos/protocol/https-route';
import { signPublicV2 } from '@gyblos/protocol/public-v2';

import {
  discoveryHome,
  discoveryResponse,
  discoveryRun,
} from './buyer-discovery';

export const origin = 'https://infer.example.com';
export const other = 'https://next.example.com';
const identity = { rpcUrl: 'https://rpc.example.com' };

export async function fixture(t: TestContext) {
  const home = await discoveryHome();
  t.after(() => home.close());
  const run = await discoveryRun();
  t.after(() => run.wire.close());
  const { entry, nodeSigner } = run;
  const first = {
    ...entry,
    httpsProof: await sellerHttpsProof(entry.presence, origin, nodeSigner),
  };
  const now = run.context.now;
  const seller = run.config.sellers[0]!;
  const { nodeId, owner } = seller;
  const manual = {
    ...seller,
    manualTrust: true,
    relayUrl: 'https://relay.example.com',
    directAddresses: ['127.0.0.1:4444'],
  };
  const discovery = {
    ...run.config.discovery,
    transport: BUYER_TRANSPORT.HTTPS,
  };
  const config = {
    ...run.config,
    discovery,
    sellers: [seller],
    pinnedNodeId: nodeId,
  };
  const open = {
    ...config,
    sellers: [],
    identity,
    discovery: { ...discovery, open: true as const },
  };
  const auto = {
    ...open,
    discovery: { ...open.discovery, transport: BUYER_TRANSPORT.AUTO },
  };
  const known = async () => [
    { nodeId, owner, selection: config.request.selection, answeredAt: now() },
  ];
  const confirmed = {
    openRelay: manual.relayUrl,
    verifyIdentity: async () => true,
  };
  const read = (rows: unknown[]) => ({
    now,
    fetch: async () => discoveryResponse(rows),
  });
  const second = async () => {
    const presence = await signPublicV2(
      {
        ...entry.presence.record,
        sequence: entry.presence.record.sequence + 1,
      },
      nodeSigner,
    );
    return {
      ...entry,
      presence,
      httpsProof: await sellerHttpsProof(presence, other, nodeSigner),
    };
  };
  return {
    home,
    state: home.state,
    run,
    config,
    open,
    auto,
    known,
    confirmed,
    entry,
    first,
    second,
    read,
    nodeId,
    owner,
    now,
    manual,
  };
}
