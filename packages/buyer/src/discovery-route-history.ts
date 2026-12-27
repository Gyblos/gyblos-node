import { createHash } from 'node:crypto';

import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import type { DiscoveredSeller } from '@gyblos/discovery-http';
import { canonicalJson } from '@gyblos/protocol';
import { controlArray, controlHex } from '@gyblos/protocol/control-validation';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { readFailures } from './catalog-reread';
import { BUYER_DISCOVERY } from './constants';
import { matchesDiscovery } from './discovery-admission';
import { unblocked, type DiscoveryRow } from './discovery-state';

interface Route {
  owner: string;
  digest: string;
  verified: number;
  proof: string | undefined;
  iroh: boolean;
}

const fingerprint = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
function savedRoutes(path: string) {
  const { maxStateBytes, maxStateRows } = BUYER_DISCOVERY;
  const failed = readFailures();
  let hashes = new Map<string, string>();
  async function read() {
    const value = await readPrivateFile(path, maxStateBytes);
    if (value === undefined) return new Map<string, string>();
    const data: unknown = JSON.parse(value);
    const entries = controlArray(data, maxStateRows);
    return new Map(
      entries.map((item) => {
        const [key, proof] = controlArray(item, 2);
        return [controlHex(key), controlHex(proof)];
      }),
    );
  }
  return {
    matches: (row: DiscoveryRow, proof: string) =>
      hashes.get(row.presenceDigest) === proof,
    async update(edit: (known: Map<string, string>) => boolean) {
      try {
        hashes = await read();
        if (!edit(hashes)) return;
        if (hashes.size > maxStateRows)
          hashes.delete(hashes.keys().next().value!);
        await writePrivateFile(
          path,
          JSON.stringify([...hashes]),
          maxStateBytes,
        );
      } catch {
        hashes.clear();
        failed();
      }
    },
  };
}

export function routeHistory(
  rows: () => ReadonlyMap<string, DiscoveryRow>,
  environment: HomeEnvironment,
) {
  const routes = new Map<string, Route>();
  const saved = savedRoutes(
    rolePathIn(environment, 'buyer', ROLE_FILES.buyerDiscoveryRoutes),
  );
  function remembered(row: DiscoveryRow | undefined) {
    const held = row && routes.get(row.nodeId);
    return held &&
      row &&
      held.owner === row.owner &&
      held.digest === row.catalogDigest &&
      held.verified === row.highWater &&
      unblocked(row)
      ? held
      : undefined;
  }
  return {
    currentRoute(
      { presence, httpsOrigin, irohAvailable }: DiscoveredSeller,
      now: number,
    ) {
      const { nodeId, owner, catalogDigest: digest } = presence;
      const row = rows().get(nodeId);
      if (
        !row ||
        row.catalogDigest !== digest ||
        !matchesDiscovery(rows(), presence, now)
      )
        return false;
      const iroh = !httpsOrigin || irohAvailable === true;
      const proof = fingerprint([presence, httpsOrigin ?? null, iroh]);
      if (row.highWater !== presence.sequence && !saved.matches(row, proof))
        return false;
      routes.delete(nodeId);
      routes.set(nodeId, {
        owner,
        digest,
        verified: row.highWater,
        iroh,
        proof,
      });
      if (routes.size > BUYER_DISCOVERY.maxStateRows)
        routes.delete(routes.keys().next().value!);
      return true;
    },
    knownIroh({ nodeId, owner }: Pick<DiscoveryRow, 'nodeId' | 'owner'>) {
      const held = remembered(rows().get(nodeId));
      return held?.owner === owner && held.iroh;
    },
    async advance(previous: DiscoveryRow | undefined, row: DiscoveryRow) {
      const held = remembered(previous);
      if (!held || held.owner !== row.owner || row.highWater <= held.verified)
        return;
      if (held.digest !== row.catalogDigest) held.proof = undefined;
      held.digest = row.catalogDigest;
      held.verified = row.highWater;
      const proof = held.proof;
      if (proof)
        await saved.update((hashes) => {
          if (previous) hashes.delete(previous.presenceDigest);
          hashes.set(row.presenceDigest, proof);
          return true;
        });
    },
    indexed(entries: readonly DiscoveryRow[]) {
      return saved.update((hashes) => {
        let changed = false;
        for (const { presenceDigest } of entries)
          if (hashes.delete(presenceDigest)) changed = true;
        return changed;
      });
    },
  };
}
