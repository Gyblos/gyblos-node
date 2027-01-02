// Builds reads and expiry cleanup with the typed ORM schema. Listing pages only index keys, in NodeId
// order, before reading the selected signed envelopes; no query contains request metadata.
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';

import { CONTROL_LIMITS, SELLER_HTTPS } from '@gyblos/protocol/constants';
import type { DiscoveryTransport } from '@gyblos/protocol/https-route';

import { DISCOVERY_LISTING_INDEXES } from './constants';
import type { DiscoveryDatabase } from './d1-client';
import {
  catalogs,
  models,
  nodes,
  presence,
  waitingCatalogs,
  withdrawals,
} from './schema';
import {
  absolute,
  columnField,
  coveringIndex,
  whenElse,
} from './sqlite-expressions';
import type { SellerQuery } from './storage';
import { historyPruneQueries } from './storage-history';

// Built-in aggregates default to Number coercion. Keep external values unchanged so the storage
// boundary still rejects malformed numeric text, nulls and non-integers instead of accepting them.
const driverValue = (value: unknown) => value;

export function withdrawnCatalog(database: DiscoveryDatabase) {
  return database
    .select({ nodeId: withdrawals.nodeId })
    .from(withdrawals)
    .where(
      and(
        eq(withdrawals.nodeId, catalogs.nodeId),
        eq(withdrawals.digest, catalogs.digest),
      ),
    );
}
export function newerThanStored(database: DiscoveryDatabase) {
  const stored = alias(catalogs, 'stored');
  return notExists(
    database
      .select({ nodeId: stored.nodeId })
      .from(stored)
      .where(
        and(
          eq(stored.nodeId, waitingCatalogs.nodeId),
          gt(stored.sequence, waitingCatalogs.sequence),
        ),
      ),
  );
}
export function nodeStateQuery(database: DiscoveryDatabase, nodeId: string) {
  const current = (
    name: 'sequence' | 'digest' | 'issuedAt' | 'expiresAt' | 'json',
  ) =>
    whenElse<unknown>(
      isNotNull(waitingCatalogs.nodeId),
      waitingCatalogs[name],
      catalogs[name],
    ).as(name);
  return database
    .select({
      lastSequence: nodes.lastSequence,
      publishWindow: nodes.publishWindow,
      publishCount: nodes.publishCount,
      sequence: current('sequence'),
      digest: current('digest'),
      issuedAt: current('issuedAt'),
      expiresAt: current('expiresAt'),
      json: current('json'),
      withdrawn: exists(withdrawnCatalog(database)).as('withdrawn'),
    })
    .from(nodes)
    .leftJoin(catalogs, eq(catalogs.nodeId, nodes.nodeId))
    .leftJoin(
      waitingCatalogs,
      and(eq(waitingCatalogs.nodeId, nodes.nodeId), newerThanStored(database)),
    )
    .where(eq(nodes.nodeId, nodeId));
}
function currentProof() {
  return eq(absolute(presence.httpsSequence), presence.sequence);
}
function currentTransport(transport?: DiscoveryTransport) {
  if (transport === SELLER_HTTPS.auto) return undefined;
  return transport
    ? currentProof()
    : or(
        isNull(presence.httpsSequence),
        ne(presence.httpsSequence, presence.sequence),
      );
}
export function listingQuery(database: DiscoveryDatabase, query: SellerQuery) {
  const after = query.after;
  const page = database.$with('page').as(
    database
      .select({
        nodeId: columnField(models.nodeId, 'nodeId'),
      })
      .from(models)
      .innerJoin(
        coveringIndex(catalogs, DISCOVERY_LISTING_INDEXES.CATALOG),
        eq(catalogs.nodeId, models.nodeId),
      )
      .innerJoin(
        coveringIndex(presence, DISCOVERY_LISTING_INDEXES.PRESENCE),
        and(
          eq(presence.nodeId, models.nodeId),
          eq(presence.digest, catalogs.digest),
        ),
      )
      .where(
        and(
          eq(models.modelId, query.model),
          currentTransport(query.transport),
          lte(catalogs.issuedAt, query.now + CONTROL_LIMITS.clockSkewMs),
          gt(catalogs.expiresAt, query.now),
          lte(presence.issuedAt, query.now + CONTROL_LIMITS.clockSkewMs),
          gt(presence.expiresAt, query.now),
          notExists(
            database
              .select({
                nodeId: columnField(withdrawals.nodeId, 'nodeId'),
              })
              .from(
                coveringIndex(
                  withdrawals,
                  DISCOVERY_LISTING_INDEXES.WITHDRAWAL,
                ),
              )
              .where(
                and(
                  eq(withdrawals.nodeId, catalogs.nodeId),
                  eq(withdrawals.digest, catalogs.digest),
                ),
              ),
          ),
          after ? gt(models.nodeId, after.nodeId) : undefined,
        ),
      )
      .orderBy(asc(models.nodeId))
      .limit(query.limit),
  );
  return database
    .with(page)
    .select({
      nodeId: page.nodeId,
      catalogJson: columnField(catalogs.json, 'catalogJson'),
      policy: columnField(catalogs.policy, 'policy'),
      presenceJson: columnField(presence.json, 'presenceJson'),
      ...(query.transport && {
        httpsProof: whenElse<string | null>(
          currentProof(),
          presence.httpsProof,
          null,
        ).as('httpsProof'),
      }),
    })
    .from(page)
    .innerJoin(catalogs, eq(catalogs.nodeId, page.nodeId))
    .innerJoin(presence, eq(presence.nodeId, page.nodeId))
    .orderBy(asc(page.nodeId));
}
export function recordCountsQuery(database: DiscoveryDatabase, now: number) {
  return database
    .select({ n: count().mapWith(driverValue).as('n') })
    .from(catalogs)
    .where(gt(catalogs.expiresAt, now))
    .unionAll(
      database
        .select({ n: count().mapWith(driverValue).as('n') })
        .from(presence)
        .where(gt(presence.expiresAt, now)),
    )
    .unionAll(
      database
        .select({ n: count().mapWith(driverValue).as('n') })
        .from(withdrawals)
        .where(gt(withdrawals.expiresAt, now)),
    );
}

export function activeVersionsQuery(
  database: DiscoveryDatabase,
  now: number,
  limit: number,
  nodeId?: string,
) {
  return database
    .select({
      nodeId: presence.nodeId,
      version: presence.releaseVersion,
      versionSequence: presence.versionSequence,
      sequence: presence.sequence,
    })
    .from(presence)
    .innerJoin(
      catalogs,
      and(
        eq(catalogs.nodeId, presence.nodeId),
        eq(catalogs.digest, presence.digest),
      ),
    )
    .where(
      and(
        nodeId ? eq(presence.nodeId, nodeId) : undefined,
        lte(catalogs.issuedAt, now + CONTROL_LIMITS.clockSkewMs),
        gt(catalogs.expiresAt, now),
        lte(presence.issuedAt, now + CONTROL_LIMITS.clockSkewMs),
        gt(presence.expiresAt, now),
        notExists(withdrawnCatalog(database)),
      ),
    )
    .orderBy(asc(presence.nodeId))
    .limit(limit);
}
export function modelsQuery(
  database: DiscoveryDatabase,
  now: number,
  limit: number,
  transport?: DiscoveryTransport,
) {
  const sellers = countDistinct(models.nodeId)
    .mapWith(driverValue)
    .as('sellers');
  return database
    .select({ modelId: models.modelId, sellers })
    .from(models)
    .innerJoin(catalogs, eq(catalogs.nodeId, models.nodeId))
    .innerJoin(
      presence,
      and(
        eq(presence.nodeId, models.nodeId),
        eq(presence.digest, catalogs.digest),
      ),
    )
    .where(
      and(
        lte(catalogs.issuedAt, now + CONTROL_LIMITS.clockSkewMs),
        gt(catalogs.expiresAt, now),
        lte(presence.issuedAt, now + CONTROL_LIMITS.clockSkewMs),
        gt(presence.expiresAt, now),
        currentTransport(transport),
        notExists(withdrawnCatalog(database)),
      ),
    )
    .groupBy(models.modelId)
    .orderBy(desc(sellers), asc(models.modelId))
    .limit(limit);
}
// A live presence that references the catalog's digest.
export function livePresence(database: DiscoveryDatabase, now: number) {
  return database
    .select({ nodeId: presence.nodeId })
    .from(presence)
    .where(
      and(
        eq(presence.nodeId, catalogs.nodeId),
        eq(presence.digest, catalogs.digest),
        lte(presence.issuedAt, now + CONTROL_LIMITS.clockSkewMs),
        gt(presence.expiresAt, now),
      ),
    );
}
// Every stored catalog with what GET /v1/network needs to tell online from withdrawn.
export function catalogStatusQuery(
  database: DiscoveryDatabase,
  now: number,
  limit: number,
) {
  return database
    .select({
      nodeId: catalogs.nodeId,
      issuedAt: catalogs.issuedAt,
      expiresAt: catalogs.expiresAt,
      alive: exists(livePresence(database, now)).as('alive'),
      withdrawn: exists(withdrawnCatalog(database)).as('withdrawn'),
    })
    .from(catalogs)
    .orderBy(asc(catalogs.nodeId))
    .limit(limit);
}
// The models of the catalogs online now (live, not withdrawn, with a live presence), by NodeId.
export function onlineModelsQuery(
  database: DiscoveryDatabase,
  now: number,
  limit: number,
) {
  return database
    .select({ nodeId: models.nodeId, modelId: models.modelId })
    .from(models)
    .innerJoin(catalogs, eq(catalogs.nodeId, models.nodeId))
    .where(
      and(
        lte(catalogs.issuedAt, now + CONTROL_LIMITS.clockSkewMs),
        gt(catalogs.expiresAt, now),
        exists(livePresence(database, now)),
        notExists(withdrawnCatalog(database)),
      ),
    )
    .orderBy(asc(models.nodeId), asc(models.modelId))
    .limit(limit);
}
export function pruneQueries(database: DiscoveryDatabase, now: number) {
  return [
    ...historyPruneQueries(database, now),
    database.delete(presence).where(lte(presence.expiresAt, now)),
    database
      .delete(models)
      .where(
        inArray(
          models.nodeId,
          database
            .select({ nodeId: catalogs.nodeId })
            .from(catalogs)
            .where(lte(catalogs.expiresAt, now)),
        ),
      ),
    database.delete(catalogs).where(lte(catalogs.expiresAt, now)),
    database.delete(waitingCatalogs).where(lte(waitingCatalogs.expiresAt, now)),
    database.delete(withdrawals).where(
      and(
        lte(withdrawals.expiresAt, now),
        notExists(
          database
            .select({ nodeId: catalogs.nodeId })
            .from(catalogs)
            .where(
              and(
                eq(catalogs.nodeId, withdrawals.nodeId),
                eq(catalogs.digest, withdrawals.digest),
                gt(catalogs.expiresAt, now),
              ),
            ),
        ),
      ),
    ),
    database.delete(nodes).where(lte(nodes.retainUntil, now)),
  ] as const;
}
