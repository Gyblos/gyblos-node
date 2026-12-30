import { readFileSync } from 'node:fs';

import { EndpointAddr } from '@number0/iroh';

import type { BindEndpointOptions } from '@gyblos/transport-iroh/endpoint';

import { bindEndpoint as bindLoopback } from './cli-e2e-endpoint';
import { JOURNEY_ENV } from './desktop-journey-constants';

export {
  assertConfiguredRelay,
  endpointProtocols,
  irohAddress,
  irohTicket,
  waitForHomeRelay,
  primaryRelayUrl,
  requireConfiguredRelay,
} from './cli-e2e-endpoint';

function peerAddresses(nodeId: string) {
  const peers: unknown = JSON.parse(
    readFileSync(process.env[JOURNEY_ENV.peers] ?? '', 'utf8'),
  );
  const found: unknown =
    typeof peers === 'object' && peers !== null
      ? Reflect.get(peers, nodeId)
      : undefined;
  return Array.isArray(found) ? found.map(String) : [];
}

export async function bindEndpoint(
  secret: number[],
  options: BindEndpointOptions = {},
) {
  const endpoint = await bindLoopback(secret, options);
  const connect = endpoint.connect.bind(endpoint);
  endpoint.connect = (remote, alpn) =>
    connect(
      new EndpointAddr(
        remote.id(),
        undefined,
        peerAddresses(remote.id().toString()),
      ),
      alpn,
    );
  return endpoint;
}
