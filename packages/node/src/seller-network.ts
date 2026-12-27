import { TRANSPORT_TIMEOUTS } from '@gyblos/config';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import type { SellerEndpoint } from '@gyblos/protocol/peer';
import { bindHttpsSeller } from '@gyblos/transport-https';
import { withDeadline } from '@gyblos/transport-iroh/deadline';
import {
  bindEndpoint,
  endpointProtocols,
  irohTicket,
  type BindEndpointOptions,
} from '@gyblos/transport-iroh/endpoint';

import { NODE_ERROR_CODES, SELLER_TRANSPORT_MODES } from './constants';
import { NodeError } from './errors';
import { peerIdentity } from './peer';
import { nodeSecret } from './roles';
import { loadSellerTls, type SellerSettings } from './seller-settings';

async function startIroh(
  secret: number[],
  settings: SellerSettings,
  services: BindEndpointOptions,
  bind: typeof bindEndpoint,
) {
  const endpoint = await bind(secret, {
    ...services,
    relayOnly: settings.relayOnly,
    bindAddress: settings.irohBind,
    externalAddress: settings.irohExternalAddress,
    relayEnvironment: settings.relayEnvironment,
  });
  try {
    await withDeadline(
      endpoint.online(),
      TRANSPORT_TIMEOUTS.connectMs,
      () => {},
    );
    return endpoint;
  } catch (cause) {
    await endpoint.close().catch(() => {});
    throw new NodeError(NODE_ERROR_CODES.SELLER_RELAY_OFFLINE, { cause });
  }
}

export async function bindSellerEndpoint(
  settings: SellerSettings,
  nodeId: string,
  sellsSessions: boolean,
  bind: typeof bindEndpoint = bindEndpoint,
) {
  const secret = await nodeSecret(P2P_ROLES.SELLER);
  const identity = await peerIdentity(secret);
  if (identity.nodeId !== nodeId)
    throw new Error('Node key changed unexpectedly.');
  const services = {
    http: false,
    control: true,
    freeExecution: true,
    batchSessions: sellsSessions,
    batchBlocks: sellsSessions,
    receipts: true,
  };
  const endpoints: SellerEndpoint[] = [];
  const serving = {
    close: async () => {
      await Promise.all(endpoints.map((endpoint) => endpoint.close()));
    },
  };
  try {
    const { https, transportMode } = settings;
    if (https) {
      const tls = await loadSellerTls(process.env, https.origin);
      const listener = await bindHttpsSeller({
        ...https,
        ...tls,
        ...identity,
        alpns: endpointProtocols(services),
        limits: settings.limits.transport,
      }).catch((cause: unknown) => {
        if (transportMode === SELLER_TRANSPORT_MODES.BOTH) return undefined;
        throw new NodeError(NODE_ERROR_CODES.SELLER_HTTPS_OFFLINE, { cause });
      });
      if (listener) endpoints.push(listener);
    }
    const httpsOrigin = endpoints.length ? https?.origin : undefined;
    const iroh =
      transportMode === SELLER_TRANSPORT_MODES.HTTPS
        ? undefined
        : await startIroh(secret, settings, services, bind).catch(
            (error: unknown) => {
              if (!httpsOrigin) throw error;
              return undefined;
            },
          );
    if (iroh) {
      endpoints.push(iroh);
      if (iroh.id().toString() !== nodeId)
        throw new Error('Node key changed unexpectedly.');
    }
    const address = iroh?.addr();
    const info = {
      relayUrl: address?.relayUrl() ?? null,
      directAddresses: settings.relayOnly
        ? []
        : (address?.directAddresses() ?? []),
    };
    const mode = httpsOrigin
      ? iroh
        ? SELLER_TRANSPORT_MODES.BOTH
        : SELLER_TRANSPORT_MODES.HTTPS
      : SELLER_TRANSPORT_MODES.IROH;
    return {
      endpoints,
      info,
      nodeSigner: identity.signer,
      serving,
      offerTicket: address ? irohTicket(address) : undefined,
      mode,
      httpsOrigin,
    };
  } catch (error) {
    await serving.close().catch(() => {});
    throw error;
  }
}
