import { createHash } from 'node:crypto';

import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import type { DiscoveredSeller } from '@gyblos/discovery-http';
import { canonicalJson } from '@gyblos/protocol';
import {
  controlArray,
  controlHex,
  controlInteger,
  controlObject,
} from '@gyblos/protocol/control-validation';
import {
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { readFailures } from './catalog-reread';
import { BUYER_DISCOVERY } from './constants';
import { matchesDiscovery } from './discovery-admission';
import { unblocked, type DiscoveryRow } from './discovery-state';

export interface IndexRead {
  allowOwnerChange?: boolean;
  listings?: ReadonlyMap<string, DiscoveredSeller>;
}
interface Proof {
  sequence: number;
  listing: string;
  target: string;
}
interface Route {
  owner: string;
  digest: string;
  verified: number;
  proof: Proof | undefined;
  iroh: boolean;
}

const fingerprint = (value: unknown) =>
  createHash('sha256').update(canonicalJson(value)).digest('hex');
function proofOf({
  presence,
  httpsOrigin,
  irohAvailable,
}: DiscoveredSeller): Proof {
  return {
    sequence: presence.sequence,
    listing: fingerprint(presence),
    target: fingerprint([
      presence.nodeId,
      presence.owner,
      presence.catalogDigest,
      httpsOrigin ?? null,
      irohAvailable === true,
    ]),
  };
}
function parseProof(value: unknown): Proof {
  const proof = controlObject(value, ['sequence', 'listing', 'target']);
  return {
    sequence: controlInteger(proof.sequence, 1),
    listing: controlHex(proof.listing),
    target: controlHex(proof.target),
  };
}
function savedRoutes(path: string) {
  const { maxStateBytes, maxStateRows } = BUYER_DISCOVERY;
  const failed = readFailures();
  let hashes = new Map<string, Proof>();
  async function read() {
    const value = await readPrivateFile(path, maxStateBytes);
    if (value === undefined) return new Map<string, Proof>();
    const data: unknown = JSON.parse(value);
    const entries = controlArray(data, maxStateRows);
    return new Map(
      entries.map((item) => {
        const [key, proof] = controlArray(item, 2);
        return [controlHex(key), parseProof(proof)];
      }),
    );
  }
  return {
    matches(row: DiscoveryRow, proof: Proof) {
      const held = hashes.get(row.presenceDigest);
      return (
        held?.target === proof.target &&
        held.sequence === proof.sequence &&
        held.listing === proof.listing
      );
    },
    async update(edit: (known: Map<string, Proof>) => boolean) {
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

function advanceProof(
  hashes: Map<string, Proof>,
  previous: DiscoveryRow | undefined,
  row: DiscoveryRow,
  proof: Proof,
) {
  const latest = previous && hashes.get(previous.presenceDigest);
  if (previous) hashes.delete(previous.presenceDigest);
  hashes.set(
    row.presenceDigest,
    latest && latest.sequence > proof.sequence ? latest : proof,
  );
  return true;
}

function renew(
  hashes: Map<string, Proof>,
  rows: ReadonlyMap<string, DiscoveryRow>,
  listings: IndexRead['listings'],
) {
  let changed = false;
  for (const [nodeId, seller] of listings ?? []) {
    const row = rows.get(nodeId);
    if (!row || !unblocked(row)) continue;
    const held = hashes.get(row.presenceDigest);
    const { sequence } = seller.presence;
    if (!held || sequence <= held.sequence || sequence >= row.highWater)
      continue;
    const next = proofOf(seller);
    if (next.target !== held.target) continue;
    hashes.set(row.presenceDigest, next);
    changed = true;
  }
  return changed;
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
    currentRoute(seller: DiscoveredSeller, now: number) {
      const { presence, httpsOrigin, irohAvailable } = seller;
      const { nodeId, owner, catalogDigest: digest } = presence;
      const row = rows().get(nodeId);
      if (
        !row ||
        row.catalogDigest !== digest ||
        !matchesDiscovery(rows(), presence, now)
      )
        return false;
      const iroh = !httpsOrigin || irohAvailable === true;
      const proof = proofOf(seller);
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
        await saved.update((hashes) =>
          advanceProof(hashes, previous, row, proof),
        );
    },
    indexed(
      entries: readonly DiscoveryRow[],
      accepted: readonly boolean[],
      listings: IndexRead['listings'],
    ) {
      return saved.update((hashes) => {
        let changed = false;
        for (const [i, { presenceDigest }] of entries.entries())
          if (accepted[i] && hashes.delete(presenceDigest)) changed = true;
        return renew(hashes, rows(), listings) || changed;
      });
    },
  };
}
