import {
  and,
  eq,
  exists,
  gt,
  gte,
  lt,
  lte,
  notExists,
  notInArray,
  type SQL,
} from 'drizzle-orm';

import { CONTROL_LIMITS } from '@gyblos/protocol/constants';

import type { DiscoveryDatabase } from './d1-client';
import { catalogs, models, nodes, waitingCatalogs } from './schema';
import {
  excludedField,
  jsonColumnRows,
  jsonColumnValues,
  valueField,
} from './sqlite-expressions';
import type { StoredEntry } from './storage';
import {
  livePresence,
  newerThanStored,
  withdrawnCatalog,
} from './storage-queries';

export const waitingFor = (
  database: DiscoveryDatabase,
  entry: StoredEntry,
  ...conditions: SQL[]
) =>
  database
    .select({ nodeId: waitingCatalogs.nodeId })
    .from(waitingCatalogs)
    .where(
      and(
        eq(waitingCatalogs.nodeId, entry.nodeId),
        newerThanStored(database),
        ...conditions,
      ),
    );

export function notListed(database: DiscoveryDatabase, entry: StoredEntry) {
  const { now } = entry.admission;
  return notExists(
    database
      .select({ nodeId: catalogs.nodeId })
      .from(catalogs)
      .where(
        and(
          eq(catalogs.nodeId, entry.nodeId),
          lte(catalogs.issuedAt, now + CONTROL_LIMITS.clockSkewMs),
          gt(catalogs.expiresAt, now),
          exists(livePresence(database, now)),
          notExists(withdrawnCatalog(database)),
        ),
      ),
  );
}

const catalogFields = (table: typeof catalogs | typeof waitingCatalogs) => ({
  owner: excludedField(table.owner),
  sequence: excludedField(table.sequence),
  issuedAt: excludedField(table.issuedAt),
  expiresAt: excludedField(table.expiresAt),
  digest: excludedField(table.digest),
  json: excludedField(table.json),
  policy: excludedField(table.policy),
});

export function holdQuery(
  database: DiscoveryDatabase,
  entry: StoredEntry,
  won: SQL,
) {
  const known = database
    .select({ nodeId: catalogs.nodeId })
    .from(catalogs)
    .where(
      and(
        eq(catalogs.nodeId, entry.nodeId),
        gte(catalogs.sequence, entry.sequence),
      ),
    );
  return database
    .insert(waitingCatalogs)
    .select(
      database
        .select({
          nodeId: nodes.nodeId,
          owner: valueField(entry.owner, 'owner'),
          sequence: valueField(entry.sequence, 'sequence'),
          issuedAt: valueField(entry.issuedAt, 'issuedAt'),
          expiresAt: valueField(entry.expiresAt, 'expiresAt'),
          digest: valueField(entry.digest, 'digest'),
          json: valueField(entry.json, 'json'),
          policy: valueField(entry.policy ?? null, 'policy'),
          models: valueField(JSON.stringify(entry.models), 'models'),
        })
        .from(nodes)
        .where(and(eq(nodes.nodeId, entry.nodeId), won, notExists(known))),
    )
    .onConflictDoUpdate({
      target: waitingCatalogs.nodeId,
      setWhere: lt(
        waitingCatalogs.sequence,
        excludedField(waitingCatalogs.sequence),
      ),
      set: {
        ...catalogFields(waitingCatalogs),
        models: excludedField(waitingCatalogs.models),
      },
    });
}

export function promoteQueries(
  database: DiscoveryDatabase,
  entry: StoredEntry,
  won: SQL,
) {
  const held = eq(waitingCatalogs.nodeId, entry.nodeId);
  const waiting = and(held, newerThanStored(database))!;
  return [
    database
      .insert(catalogs)
      .select(
        database
          .select({
            nodeId: waitingCatalogs.nodeId,
            owner: waitingCatalogs.owner,
            sequence: waitingCatalogs.sequence,
            issuedAt: waitingCatalogs.issuedAt,
            expiresAt: waitingCatalogs.expiresAt,
            digest: waitingCatalogs.digest,
            json: waitingCatalogs.json,
            policy: waitingCatalogs.policy,
          })
          .from(waitingCatalogs)
          .where(and(waiting, won)),
      )
      .onConflictDoUpdate({
        target: catalogs.nodeId,
        set: catalogFields(catalogs),
      }),
    database
      .delete(models)
      .where(
        and(
          eq(models.nodeId, entry.nodeId),
          won,
          exists(waitingFor(database, entry)),
          notInArray(
            models.modelId,
            jsonColumnValues(waitingCatalogs.models, waiting),
          ),
        ),
      ),
    database
      .insert(models)
      .select(
        jsonColumnRows(
          entry.nodeId,
          waitingCatalogs.models,
          and(waiting, won)!,
        ),
      )
      .onConflictDoNothing(),
    database.delete(waitingCatalogs).where(and(held, won)),
  ];
}
