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
  return createSharedOrm(database, schema, 'credits');
}
export type CreditsDatabase = ReturnType<typeof createD1Orm>;
