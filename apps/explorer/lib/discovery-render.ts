// Owns a render's read of the discovery snapshot: from the Worker's KV binding (DISCOVERY), read once per
// render (the Network and Models sections share it). Under `next dev`, which has no binding, a render
// runs the scheduled read itself, at most once per DISCOVERY.reuseMs; a deployed Worker without the
// binding shows the index as unavailable.
import { getCloudflareContext } from '@opennextjs/cloudflare';
import { cache } from 'react';

import type { ExplorerNetwork } from './config';
import { DISCOVERY } from './constants';
import {
  readIndex,
  unavailable,
  type DiscoverySnapshot,
  type StoredDiscovery,
} from './discovery';
import {
  loadSnapshot,
  snapshotOf,
  type DiscoveryKv,
} from './discovery-snapshot';
import { requestNetwork } from './request-network';

declare global {
  interface CloudflareEnv {
    DISCOVERY?: DiscoveryKv;
  }
}

function binding(): DiscoveryKv | null {
  try {
    return getCloudflareContext().env.DISCOVERY ?? null;
  } catch {
    return null;
  }
}

// The development server's last run (a Node process, where a value is shared by every request).
let development: Partial<
  Record<ExplorerNetwork['id'], { at: number; stored: StoredDiscovery }>
> = {};

export const getDiscovery = cache(async (): Promise<DiscoverySnapshot> => {
  const { network } = await requestNetwork();
  const kv = binding();
  if (kv) return loadSnapshot(kv, Date.now(), network);
  if (process.env.NODE_ENV !== 'development')
    return unavailable('no DISCOVERY binding');
  let last = development[network.id];
  if (!last || Date.now() - last.at >= DISCOVERY.reuseMs) {
    const { stored } = await readIndex(last?.stored ?? null, Date.now, network);
    last = { at: Date.now(), stored };
    development = { ...development, [network.id]: last };
  }
  return snapshotOf(last.stored, Date.now());
});
