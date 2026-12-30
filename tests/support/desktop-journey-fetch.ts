import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { MAINNET_RPC_URL } from '@gyblos/config';
import { BUYER_AUTH_ORIGIN } from '@gyblos/config/buyer-auth';
import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { cliE2eUntil } from './cli-e2e-wait';
import { JOURNEY_ENV, type JourneyRoutes } from './desktop-journey-constants';

export const JOURNEY_HELD_CHECK = 'held-check';
const LOOPBACK: readonly string[] = ['127.0.0.1', 'localhost', '[::1]'];
const REGISTRY_READS: readonly unknown[] = [
  'getProgramAccounts',
  'getMultipleAccounts',
];

function record(value: unknown) {
  return typeof value === 'object' && value !== null
    ? new Map<string, unknown>(Object.entries(value))
    : new Map<string, unknown>();
}

export function journeyRoutes(): JourneyRoutes {
  const routes = record(JSON.parse(process.env[JOURNEY_ENV.routes] ?? '{}'));
  const url = (name: string) => {
    const value = routes.get(name);
    if (
      typeof value !== 'string' ||
      !LOOPBACK.includes(new URL(value).hostname)
    )
      throw new Error(`Invalid journey route ${name}.`);
    return value;
  };
  return {
    auth: url('auth'),
    chain: url('chain'),
    index: url('index'),
    registry: url('registry'),
  };
}

export function journeyBlocked(target: string): never {
  const log = process.env[JOURNEY_ENV.blocked];
  if (log) appendFileSync(log, target + '\n');
  throw new Error('External access forbidden in the desktop journey.');
}

const notHeld = () =>
  cliE2eUntil(
    async () =>
      !existsSync(
        join(process.env[JOURNEY_ENV.root] ?? '', JOURNEY_HELD_CHECK),
      ) || undefined,
    () => undefined,
    'the journey let the check go on',
  );

export function journeyFetch(
  routes: JourneyRoutes,
  original: typeof fetch,
): typeof fetch {
  const mainnetIndex = DISCOVERY_INDEX_URLS[SOLANA_NETWORKS.MAINNET];
  async function chain(init: RequestInit | undefined) {
    const body = init?.body;
    if (
      typeof body === 'string' &&
      REGISTRY_READS.includes(record(JSON.parse(body)).get('method'))
    ) {
      const known = await original(routes.registry, init);
      if (known.ok) {
        const text = await known.text();
        const result = record(JSON.parse(text)).get('result');
        const rows = Array.isArray(result)
          ? result
          : record(result).get('value');
        if (Array.isArray(rows) && rows.some((row) => row !== null))
          return new Response(text, {
            headers: { 'content-type': 'application/json' },
          });
      } else await known.body?.cancel();
    }
    return original(routes.chain, init);
  }
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (LOOPBACK.includes(url.hostname)) {
      if (url.pathname === BUYER_API.CHANNEL_ELIGIBILITY_PATH) await notHeld();
      return original(input, init);
    }
    if (url.origin === BUYER_AUTH_ORIGIN)
      return original(new URL(url.pathname, routes.auth), init);
    if (url.origin === new URL(MAINNET_RPC_URL).origin) return chain(init);
    if (url.href.startsWith(mainnetIndex))
      return original(routes.index + url.href.slice(mainnetIndex.length), init);
    return journeyBlocked(url.origin + url.pathname);
  };
}
