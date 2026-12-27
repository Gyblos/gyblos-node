import { readFile, writeFile } from 'node:fs/promises';

import { EndpointAddr, type Endpoint } from '@number0/iroh';

import { CLI_E2E_ENV } from './cli-e2e-constants';

type Peers = Readonly<Record<string, readonly string[]>>;

function parsePeers(text: string): Peers {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null)
    throw new Error('Invalid CLI E2E relay peers.');
  return Object.fromEntries(
    Object.entries(value).map(([nodeId, addresses]: [string, unknown]) => {
      if (!Array.isArray(addresses))
        throw new Error('Invalid CLI E2E relay peers.');
      return [nodeId, addresses.map(String)];
    }),
  );
}

export function cliE2eRelay(path: string) {
  const peers: Record<string, readonly string[]> = {};
  return {
    path,
    add: async (nodeId: string, addresses: readonly string[]) => {
      peers[nodeId] = addresses;
      await writeFile(path, JSON.stringify(peers));
    },
  };
}

export function dialThroughLocalRelay(endpoint: Endpoint) {
  const path = process.env[CLI_E2E_ENV.relayPeers];
  if (!path) return;
  const connect = endpoint.connect.bind(endpoint);
  endpoint.connect = async (remote, alpn) => {
    if (!remote.relayUrl() || remote.directAddresses().length)
      return connect(remote, alpn);
    const known = parsePeers(await readFile(path, 'utf8'));
    const addresses = known[remote.id().toString()];
    return connect(
      addresses ? new EndpointAddr(remote.id(), null, [...addresses]) : remote,
      alpn,
    );
  };
}
