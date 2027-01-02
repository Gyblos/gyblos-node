// Builds atomic ORM writes: admission is part of the high-water upsert and every dependent write
// is conditional on winning that upsert. Application-side reads never reserve capacity.
import {
  and,
  eq,
  exists,
  gt,
  lt,
  lte,
  notExists,
  or,
  type SQL,
} from 'drizzle-orm';

import {
  CONTROL_LIMITS,
  PUBLIC_RECORD_KINDS,
} from '@gyblos/protocol/constants';

import { NODE_PUBLISH_QUOTA } from './constants';
import type { DiscoveryDatabase } from './d1-client';
import {
  catalogs,
  nodes,
  presence,
  waitingCatalogs,
  withdrawals,
} from './schema';
import {
  maximum,
  publicationCount,
  singleRow,
  valueField,
} from './sqlite-expressions';
import type { StoredEntry } from './storage';
import { historyQueries } from './storage-history';
import { withdrawnCatalog } from './storage-queries';
import {
  holdQuery,
  notListed,
  promoteQueries,
  waitingFor,
} from './storage-renewals';
import { routeSequence } from './transport';

function currentReference(database: DiscoveryDatabase, entry: StoredEntry) {
  return database
    .select({ nodeId: catalogs.nodeId })
    .from(catalogs)
    .where(
      and(
        eq(catalogs.nodeId, entry.nodeId),
        eq(catalogs.digest, entry.digest),
        lte(
          catalogs.issuedAt,
          entry.admission.now + CONTROL_LIMITS.clockSkewMs,
        ),
        gt(catalogs.expiresAt, entry.admission.now),
        notExists(withdrawnCatalog(database)),
      ),
    );
}

export function admitNodeQuery(
  database: DiscoveryDatabase,
  entry: StoredEntry,
) {
  const window = Math.floor(entry.admission.now / NODE_PUBLISH_QUOTA.windowMs);
  const existing = database
    .select({ nodeId: nodes.nodeId })
    .from(nodes)
    .where(eq(nodes.nodeId, entry.nodeId));
  return database
    .insert(nodes)
    .select(
      database
        .select({
          nodeId: valueField(entry.nodeId, 'nodeId'),
          lastSequence: valueField(entry.sequence, 'sequence'),
          lastSignature: valueField(entry.signature, 'signature'),
          retainUntil: valueField(entry.retainUntil, 'retainUntil'),
          publishWindow: valueField(window, 'publishWindow'),
          publishCount: valueField(1, 'publishCount'),
        })
        .from(singleRow())
        .where(
          and(
            or(
              exists(existing),
              lt(database.$count(nodes), entry.admission.maxNodes),
            ),
            entry.kind === PUBLIC_RECORD_KINDS.CATALOG
              ? undefined
              : or(
                  exists(
                    waitingFor(
                      database,
                      entry,
                      eq(waitingCatalogs.digest, entry.digest),
                      lte(
                        waitingCatalogs.issuedAt,
                        entry.admission.now + CONTROL_LIMITS.clockSkewMs,
                      ),
                      gt(waitingCatalogs.expiresAt, entry.admission.now),
                    ),
                  ),
                  and(
                    notExists(waitingFor(database, entry)),
                    exists(currentReference(database, entry)),
                  ),
                ),
          ),
        ),
    )
    .onConflictDoUpdate({
      target: nodes.nodeId,
      set: {
        lastSequence: entry.sequence,
        lastSignature: entry.signature,
        retainUntil: maximum(nodes.retainUntil, entry.retainUntil),
        publishWindow: maximum(nodes.publishWindow, window),
        publishCount: publicationCount(
          nodes.publishWindow,
          nodes.publishCount,
          window,
        ),
      },
      setWhere: and(
        lt(nodes.lastSequence, entry.sequence),
        or(
          lt(nodes.publishWindow, window),
          lt(nodes.publishCount, entry.admission.maxPublications),
        ),
      ),
    })
    .returning({ nodeId: nodes.nodeId });
}
function writeGuard(database: DiscoveryDatabase, entry: StoredEntry) {
  return exists(
    database
      .select({ nodeId: nodes.nodeId })
      .from(nodes)
      .where(
        and(
          eq(nodes.nodeId, entry.nodeId),
          eq(nodes.lastSequence, entry.sequence),
          eq(nodes.lastSignature, entry.signature),
        ),
      ),
  );
}
const selectedRecord = (entry: StoredEntry) => ({
  sequence: valueField(entry.sequence, 'sequence'),
  issuedAt: valueField(entry.issuedAt, 'issuedAt'),
  expiresAt: valueField(entry.expiresAt, 'expiresAt'),
  digest: valueField(entry.digest, 'digest'),
  json: valueField(entry.json, 'json'),
});

function recordFields(entry: StoredEntry) {
  return {
    sequence: entry.sequence,
    issuedAt: entry.issuedAt,
    expiresAt: entry.expiresAt,
    digest: entry.digest,
    json: entry.json,
  };
}
function presenceQuery(database: DiscoveryDatabase, entry: StoredEntry) {
  const won = writeGuard(database, entry);
  const httpsProof = entry.httpsProof ?? null;
  const httpsSequence = routeSequence(httpsProof, entry.sequence);
  return database
    .insert(presence)
    .select(
      database
        .select({
          nodeId: valueField(entry.nodeId, 'nodeId'),
          ...selectedRecord(entry),
          releaseVersion: valueField(entry.version ?? null, 'releaseVersion'),
          versionSequence: valueField(entry.sequence, 'versionSequence'),
          httpsProof: valueField(httpsProof, 'httpsProof'),
          httpsSequence: valueField(httpsSequence, 'httpsSequence'),
        })
        .from(nodes)
        .where(and(eq(nodes.nodeId, entry.nodeId), won)),
    )
    .onConflictDoUpdate({
      target: presence.nodeId,
      setWhere: lt(presence.sequence, entry.sequence),
      set: {
        ...recordFields(entry),
        releaseVersion: entry.version ?? null,
        versionSequence: entry.sequence,
        httpsProof,
        httpsSequence,
      },
    });
}
export function recordQueries(database: DiscoveryDatabase, entry: StoredEntry) {
  const won = writeGuard(database, entry);
  if (entry.kind === PUBLIC_RECORD_KINDS.PRESENCE)
    return [
      ...promoteQueries(database, entry, won),
      presenceQuery(database, entry),
    ];
  const fields = recordFields(entry);
  const source = database
    .select({
      nodeId: valueField(entry.nodeId, 'nodeId'),
      ...selectedRecord(entry),
    })
    .from(nodes)
    .where(and(eq(nodes.nodeId, entry.nodeId), won));
  const clearPresence = (guard: SQL) =>
    database
      .delete(presence)
      .where(and(eq(presence.nodeId, entry.nodeId), guard));
  if (entry.kind === PUBLIC_RECORD_KINDS.WITHDRAWAL)
    return [
      ...promoteQueries(database, entry, won),
      database
        .insert(withdrawals)
        .select(source)
        .onConflictDoUpdate({ target: withdrawals.nodeId, set: fields }),
      clearPresence(won),
      ...historyQueries(database, entry, won),
    ];
  const replaces = and(won, notListed(database, entry))!;
  return [
    holdQuery(database, entry, won),
    clearPresence(replaces),
    ...promoteQueries(database, entry, replaces),
    ...historyQueries(database, entry, won),
  ];
}
