// Real native loopback binding for product startup: no n0 discovery/relays, but product-selected ALPNs and services.
import { Endpoint, RelayMode } from '@number0/iroh';

import { IPV6_LOOPBACK, LOCALHOST } from '@gyblos/config';
import {
  CONTROL_ALPN,
  FREE_EXECUTION,
  FREE_STREAM,
} from '@gyblos/protocol/constants';
import { SESSION_STOP } from '@gyblos/protocol/session-stop';
import { IROH_RELAY_COUNTERS } from '@gyblos/transport-iroh/constants';
import {
  endpointProtocols,
  type bindEndpoint,
  type BindEndpointOptions,
} from '@gyblos/transport-iroh/endpoint';

import { ACCEPTANCE_CODES } from './constants';
import { acceptanceAssert, AcceptanceError } from './errors';
import type { ReceiptProvider } from './receipt-provider';

export function markLoopbackReady(endpoint: Endpoint) {
  endpoint.watchHomeRelay = (announce) => {
    announce(['https://relay.example.com']);
    return { async stop() {} };
  };
  const stats = endpoint.stats.bind(endpoint);
  endpoint.stats = () => ({
    ...stats(),
    [IROH_RELAY_COUNTERS.connected]: { value: 1, description: '' },
    [IROH_RELAY_COUNTERS.closed]: { value: 0, description: '' },
  });
}

export function receiptNativeBinding(provider: Pick<ReceiptProvider, 'calls'>) {
  let dials = 0;
  let controlDials = 0;
  let seller: Endpoint | undefined;
  let beforeFirst: number | undefined;
  const bound: Endpoint[] = [];
  const protocols: ReturnType<typeof endpointProtocols>[] = [];
  const listen = async (
    secret: number[],
    options: BindEndpointOptions = {},
    withoutStop = false,
  ) => {
    try {
      const builder = Endpoint.builder();
      builder.applyMinimal();
      builder.relayMode(RelayMode.disabled());
      builder.bindAddr(`${LOCALHOST}:0`);
      builder.bindAddr(`${IPV6_LOOPBACK}:0`);
      builder.secretKey(secret);
      const alpns = endpointProtocols(options).filter(
        (protocol) => !withoutStop || protocol !== SESSION_STOP.alpn,
      );
      builder.alpns(alpns.map((value) => [...Buffer.from(value)]));
      protocols.push(alpns);
      const endpoint = await builder.bind();
      bound.push(endpoint);
      if (options.control) seller = endpoint;
      // There are no relays whose readiness could be awaited; binding and the encrypted dial prove local readiness.
      markLoopbackReady(endpoint);
      const connect = endpoint.connect.bind(endpoint);
      endpoint.connect = async (...args) => {
        if (Buffer.from(args[1]).toString() === CONTROL_ALPN) controlDials++;
        if (
          [FREE_EXECUTION.alpn, FREE_STREAM.alpn].some(
            (value) => value === Buffer.from(args[1]).toString(),
          )
        ) {
          dials++;
          beforeFirst ??= provider.calls();
        }
        return connect(...args);
      };
      acceptanceAssert(
        endpoint
          .boundSockets()
          .every(
            (value) =>
              value.startsWith(`${LOCALHOST}:`) ||
              value.startsWith(`${IPV6_LOOPBACK}:`),
          ),
      );
      return endpoint;
    } catch {
      throw new AcceptanceError(ACCEPTANCE_CODES.NATIVE_UNAVAILABLE);
    }
  };
  const bind: typeof bindEndpoint = (secret, options) =>
    listen(secret, options);
  const bindWithoutStop: typeof bindEndpoint = (secret, options) =>
    listen(secret, options, true);
  return {
    bind,
    bindWithoutStop,
    directAddresses: () => {
      acceptanceAssert(seller);
      return seller.addr().directAddresses();
    },
    nodeSigner: async (bytes: Uint8Array) => {
      acceptanceAssert(seller);
      return Uint8Array.from(
        seller
          .secretKey()
          .sign([...bytes])
          .toBytes(),
      );
    },
    dials: () => dials,
    controlDials: () => controlDials,
    beforeFirst: () => beforeFirst,
    protocols: () => protocols,
    async close() {
      await Promise.allSettled(bound.map((endpoint) => endpoint.close()));
    },
  };
}
