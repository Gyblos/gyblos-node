import { TRANSPORT_LIMITS } from '@gyblos/config';
import { BUYER_TRANSPORT, type BuyerTransport } from '@gyblos/config/network';
import { CONTROL_CAPACITY } from '@gyblos/core/constants';
import { CONTROL_CODES } from '@gyblos/protocol/constants';
import { ControlError, controlFail } from '@gyblos/protocol/control-validation';
import {
  PeerConnectionError,
  type BuyerConnection,
  type BuyerEndpoint,
  type PeerAddress,
} from '@gyblos/protocol/peer';
import {
  DIAGNOSTIC_OUTCOMES,
  DIAGNOSTIC_STEP_CODES,
} from '@gyblos/runtime/constants';
import { diagnosticCause } from '@gyblos/runtime/diagnostics';
import { stepCodeFor } from '@gyblos/runtime/request-timing';
import { createHttpsBuyer, httpsDestination } from '@gyblos/transport-https';
import { withDeadline } from '@gyblos/transport-iroh/deadline';
import { irohAddress } from '@gyblos/transport-iroh/endpoint';

import { DUAL_ROUTE_BUDGET_PARTS } from './constants';
import { beginPeerTiming } from './request-timing';

export { createHttpsBuyer, httpsDestination };

function closePeer(peer: BuyerConnection) {
  peer.close(0n, []);
}

function attemptRoute(
  viaHttps: boolean,
  dial: () => Promise<BuyerConnection>,
  first: boolean,
) {
  const finish = beginPeerTiming(viaHttps);
  let expired = false;
  const pending = dial();
  const attempt = first
    ? withDeadline(
        pending.then((connection) => {
          if (!expired) return connection;
          closePeer(connection);
          return controlFail(CONTROL_CODES.CANCELLED);
        }),
        CONTROL_CAPACITY.queryMs / DUAL_ROUTE_BUDGET_PARTS,
        () => {
          expired = true;
        },
      )
    : pending;
  if (!finish) return attempt;
  return attempt.then(
    (connection) => {
      finish(DIAGNOSTIC_STEP_CODES.OK);
      return connection;
    },
    (error: unknown) => {
      finish(
        expired
          ? DIAGNOSTIC_STEP_CODES.TIMEOUT
          : stepCodeFor(DIAGNOSTIC_OUTCOMES.FAILURE, diagnosticCause(error)),
      );
      throw error;
    },
  );
}

function permitsAlternative(error: unknown) {
  return (
    !(error instanceof ControlError) &&
    (!(error instanceof PeerConnectionError) || error.retryable)
  );
}

async function chooseRoute(
  mode: BuyerTransport,
  target: PeerAddress,
  preferred: Map<string, string>,
  dial: (viaHttps: boolean) => Promise<BuyerConnection>,
) {
  const { httpsOrigin, irohAvailable } = target;
  const canHttps = httpsOrigin !== undefined && mode !== BUYER_TRANSPORT.IROH;
  const canIroh =
    (!httpsOrigin || irohAvailable) && mode !== BUYER_TRANSPORT.HTTPS;
  if (!canIroh && !canHttps) return controlFail(CONTROL_CODES.POLICY);
  const attempt = (viaHttps: boolean, first = false) =>
    attemptRoute(viaHttps, () => dial(viaHttps), first);
  if (!canIroh || !canHttps) return attempt(canHttps);
  const id = target.id().toString();
  let web = preferred.get(id) === httpsOrigin;
  const connection = await attempt(web, true).catch((error: unknown) => {
    if (!permitsAlternative(error)) throw error;
    web = !web;
    return attempt(web);
  });
  preferred.delete(id);
  if (web) preferred.set(id, httpsOrigin);
  if (preferred.size > TRANSPORT_LIMITS.maxPeers) {
    const oldest = preferred.keys().next();
    if (!oldest.done) preferred.delete(oldest.value);
  }
  return connection;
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
      return chooseRoute(mode, target, preferred, (viaHttps) =>
        dial(target, protocol, viaHttps),
      );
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
