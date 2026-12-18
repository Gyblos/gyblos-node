// Connects Drizzle's SQLite remote driver to native D1 statements and transactional batches (same
// adapter as the discovery index; apps cannot import each other).
// Only ORM-generated queries cross this boundary; returned values remain untrusted data.
import {
  createD1Orm as createSharedOrm,
  type D1Database,
} from '@gyblos/worker/d1';

import * as schema from './schema';

export type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  D1Row,
  D1Value,
} from '@gyblos/worker/d1';

export function createD1Orm(database: D1Database) {
  return createSharedOrm(database, schema, 'collector');
}
export type CollectorDatabase = ReturnType<typeof createD1Orm>;
