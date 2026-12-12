import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  D1Row,
  D1Value,
} from '@gyblos/free-credits/d1-client';

const MIGRATIONS = new URL(
  '../../apps/free-credits/migrations/',
  import.meta.url,
);

type Sqlite = InstanceType<typeof import('node:sqlite').DatabaseSync>;

export interface SqliteCreditsD1 extends D1Database {
  raw: Sqlite;
}

class Statement implements D1PreparedStatement {
  constructor(
    private readonly sqlite: Sqlite,
    private readonly query: string,
    private readonly values: D1Value[] = [],
  ) {}

  bind(...values: D1Value[]): D1PreparedStatement {
    return new Statement(this.sqlite, this.query, values);
  }

  async all(): Promise<{ results: D1Row[] }> {
    return {
      results: this.sqlite.prepare(this.query).all(...this.values) as D1Row[],
    };
  }

  async run(): Promise<D1Result> {
    if (/\bRETURNING\b/iu.test(this.query)) {
      const results = this.sqlite
        .prepare(this.query)
        .all(...this.values) as D1Row[];
      return { meta: { changes: results.length }, results };
    }
    const result = this.sqlite.prepare(this.query).run(...this.values);
    return { meta: { changes: Number(result.changes) } };
  }
}

function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => readFileSync(new URL(file, MIGRATIONS), 'utf8'));
}

export function createSqliteCreditsD1(): SqliteCreditsD1 {
  const raw = new DatabaseSync(':memory:');
  for (const sql of migrationFiles()) raw.exec(sql);
  return {
    raw,
    prepare: (query: string) => new Statement(raw, query),
    batch: async (statements: D1PreparedStatement[]) => {
      raw.exec('BEGIN');
      try {
        const results: D1Result[] = [];
        for (const statement of statements) results.push(await statement.run());
        raw.exec('COMMIT');
        return results;
      } catch (error) {
        raw.exec('ROLLBACK');
        throw error;
      }
    },
  };
}
