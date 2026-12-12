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
const RETURNS_ROWS = /^\s*select\b|\breturning\b/iu;

type Sqlite = InstanceType<typeof import('node:sqlite').DatabaseSync>;

export interface InjectedFault {
  kind: 'statement' | 'batch';
  marker: string;
}

export interface SqliteCreditsD1 extends D1Database {
  raw: Sqlite;
  failNext(fault: InjectedFault): void;
}

class Statement implements D1PreparedStatement {
  constructor(
    private readonly database: SqliteCreditsD1Core,
    private readonly query: string,
    private readonly values: D1Value[] = [],
  ) {}

  bind(...values: D1Value[]): D1PreparedStatement {
    return new Statement(this.database, this.query, values);
  }

  matches(marker: string): boolean {
    return this.query.includes(marker);
  }

  step(): D1Result {
    return this.database.run(this.query, this.values);
  }

  async all(): Promise<{ results: D1Row[] }> {
    const result = await this.database.serial(() => this.step());
    return { results: result.results ?? [] };
  }

  async run(): Promise<D1Result> {
    return this.database.serial(() => this.step());
  }
}

interface SqliteCreditsD1Core {
  run(query: string, values: D1Value[]): D1Result;
  serial<T>(task: () => T | Promise<T>): Promise<T>;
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
  let pending: InjectedFault | null = null;
  let tail: Promise<unknown> = Promise.resolve();

  function serial<T>(task: () => T | Promise<T>): Promise<T> {
    const next = tail.then(task);
    tail = next.catch(() => undefined);
    return next;
  }

  function run(query: string, values: D1Value[]): D1Result {
    const statement = raw.prepare(query);
    const rows = RETURNS_ROWS.test(query)
      ? (statement.all(...values) as D1Row[])
      : null;
    const result: D1Result =
      rows === null
        ? { meta: { changes: Number(statement.run(...values).changes) } }
        : { meta: { changes: rows.length }, results: rows };
    const fault = pending;
    if (
      fault !== null &&
      fault.kind === 'statement' &&
      query.includes(fault.marker)
    ) {
      pending = null;
      throw new Error('injected failure after the statement');
    }
    return result;
  }

  const core: SqliteCreditsD1Core = { run, serial };

  return {
    raw,
    failNext(fault: InjectedFault) {
      pending = fault;
    },
    prepare: (query: string) => new Statement(core, query),
    batch: (statements: D1PreparedStatement[]) =>
      serial(() => {
        raw.exec('BEGIN');
        let results: D1Result[];
        try {
          results = statements.map((statement) => {
            if (!(statement instanceof Statement))
              throw new TypeError('batch takes statements of this database');
            return statement.step();
          });
        } catch (error) {
          raw.exec('ROLLBACK');
          throw error;
        }
        raw.exec('COMMIT');
        const fault = pending;
        if (
          fault !== null &&
          fault.kind === 'batch' &&
          statements.some(
            (statement) =>
              statement instanceof Statement && statement.matches(fault.marker),
          )
        ) {
          pending = null;
          throw new Error('injected failure after the batch committed');
        }
        return results;
      }),
  };
}
