import { TRANSPORT_LIMITS } from '@gyblos/config';
import { BUYER_TRANSPORT, type BuyerTransport } from '@gyblos/config/network';
import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import {
  detachedSignerFromNodeSecret,
  nodeIdFromAddress,
} from '@gyblos/identity';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { ControlError, controlFail } from '@gyblos/protocol/control-validation';
import type {
  BuyerConnection,
  BuyerEndpoint,
  PeerAddress,
} from '@gyblos/protocol/peer';
import {
  createHttpsBuyer,
  HTTPS_FAILURES,
  httpsDestination,
  HttpsPeerError,
  type PeerIdentity,
} from '@gyblos/transport-https';
import { withDeadline } from '@gyblos/transport-iroh/deadline';
import { irohAddress } from '@gyblos/transport-iroh/endpoint';

export { createHttpsBuyer, httpsDestination };

export async function peerIdentity(secret: number[]): Promise<PeerIdentity> {
  const key = await detachedSignerFromNodeSecret(Uint8Array.from(secret));
  return { nodeId: nodeIdFromAddress(key.address), signer: key.signDetached };
}

function closePeer(peer: BuyerConnection) {
  peer.close(0n, []);
}

async function firstRoute(dial: () => Promise<BuyerConnection>) {
  let expired = false;
  const attempt = dial().then((connection) => {
    if (expired) {
      closePeer(connection);
      return controlFail(CONTROL_CODES.CANCELLED);
    }
    return connection;
  });
  return withDeadline(attempt, CONTROL_CAPACITY.queryMs / 3, () => {
    expired = true;
  });
}

function permitsAlternative(error: unknown) {
  return (
    !(error instanceof ControlError) &&
    (!(error instanceof HttpsPeerError) ||
      error.code === HTTPS_FAILURES.CONNECT)
  );
}

export function routeBuyerPeers(
  mode: BuyerTransport,
  https: BuyerEndpoint,
  openIroh: () => Promise<BuyerEndpoint>,
  initial?: BuyerEndpoint,
): BuyerEndpoint {
  const preferred = new Map<string, string>();
  let native = initial;
  let binding: Promise<BuyerEndpoint> | undefined;
  let closed = false;
  const active = () => {
    if (closed) return controlFail(CONTROL_CODES.CANCELLED);
  };
  async function iroh() {
    if (native) return native;
    binding ??= openIroh()
      .then(async (endpoint) => {
        if (closed || endpoint.id().toString() !== https.id().toString()) {
          await endpoint.close();
          return controlFail(CONTROL_CODES.POLICY);
        }
        native = endpoint;
        return endpoint;
      })
      .finally(() => {
        binding = undefined;
      });
    return binding;
  }
  async function dial(
    target: PeerAddress,
    protocol: number[],
    viaHttps: boolean,
  ) {
    active();
    const id = target.id().toString();
    const endpoint = viaHttps ? https : await iroh();
    active();
    const address =
      viaHttps && target.httpsOrigin
        ? httpsDestination(id, target.httpsOrigin)
        : target.irohAvailable
          ? irohAddress(id, target.relayUrl(), target.directAddresses())
          : target;
    const connection = await endpoint.connect(address, protocol);
    if (
      closed ||
      connection.remoteId().toString() !== id ||
      !Buffer.from(connection.alpn()).equals(Buffer.from(protocol))
    ) {
      closePeer(connection);
      return controlFail(CONTROL_CODES.POLICY);
    }
    return connection;
  }
  return {
    id: () => https.id(),
    boundSockets: () => native?.boundSockets() ?? [],
    async connect(target, protocol) {
      active();
      const { httpsOrigin, irohAvailable } = target;
      const canHttps =
        httpsOrigin !== undefined && mode !== BUYER_TRANSPORT.IROH;
      const canIroh =
        (!httpsOrigin || irohAvailable) && mode !== BUYER_TRANSPORT.HTTPS;
      if (!canIroh && !canHttps) return controlFail(CONTROL_CODES.POLICY);
      if (!canIroh || !canHttps) return dial(target, protocol, canHttps);
      const id = target.id().toString();
      let web = preferred.get(id) === httpsOrigin;
      const connection = await firstRoute(() =>
        dial(target, protocol, web),
      ).catch((error: unknown) => {
        if (!permitsAlternative(error)) throw error;
        web = !web;
        return dial(target, protocol, web);
      });
      preferred.delete(id);
      if (web) preferred.set(id, httpsOrigin);
      if (preferred.size > TRANSPORT_LIMITS.maxPeers) {
        const oldest = preferred.keys().next();
        if (!oldest.done) preferred.delete(oldest.value);
      }
      return connection;
    },
    async close() {
      if (closed) return;
      closed = true;
      preferred.clear();
      await Promise.all([
        https.close(),
        native?.close(),
        binding?.catch(() => undefined),
      ]);
    },
  };
}
