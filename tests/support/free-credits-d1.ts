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

interface InjectedFault {
  kind: 'statement' | 'batch';
  marker: string;
}

export interface SqliteCreditsD1 extends D1Database {
  raw: Sqlite;
  calls: string[][];
  failNext(fault: InjectedFault): void;
  holdReads(marker: string, arrivals: number): void;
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

  text(): string {
    return this.query;
  }

  matches(marker: string): boolean {
    return this.query.includes(marker);
  }

  step(): D1Result {
    return this.database.run(this.query, this.values);
  }

  async all(): Promise<{ results: D1Row[] }> {
    this.database.calls.push([this.query]);
    await this.database.arrive(this.query);
    const result = await this.database.serial(() => this.step());
    return { results: result.results ?? [] };
  }

  async run(): Promise<D1Result> {
    this.database.calls.push([this.query]);
    await this.database.arrive(this.query);
    return this.database.serial(() => this.step());
  }
}

interface SqliteCreditsD1Core {
  calls: string[][];
  run(query: string, values: D1Value[]): D1Result;
  serial<T>(task: () => T | Promise<T>): Promise<T>;
  arrive(query: string): Promise<void>;
}

interface ReadHold {
  marker: string;
  arrivals: number;
  seen: number;
  open: () => void;
  opened: Promise<void>;
}

function migrationFiles(directory: URL): string[] {
  return readdirSync(directory)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => readFileSync(new URL(file, directory), 'utf8'));
}

export function createSqliteCreditsD1(directory = MIGRATIONS): SqliteCreditsD1 {
  const raw = new DatabaseSync(':memory:');
  for (const sql of migrationFiles(directory)) raw.exec(sql);
  const pending: InjectedFault[] = [];
  let hold: ReadHold | null = null;
  const calls: string[][] = [];
  let tail: Promise<unknown> = Promise.resolve();

  function serial<T>(task: () => T | Promise<T>): Promise<T> {
    const next = tail.then(task);
    tail = next.catch(() => undefined);
    return next;
  }

  async function arrive(query: string): Promise<void> {
    const current = hold;
    if (
      current === null ||
      !/^\s*select\b/iu.test(query) ||
      !query.includes(current.marker)
    )
      return;
    current.seen += 1;
    if (current.seen === current.arrivals) current.open();
    await current.opened;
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
    const fault = pending[0];
    if (
      fault !== undefined &&
      fault.kind === 'statement' &&
      query.includes(fault.marker)
    ) {
      pending.shift();
      throw new Error('injected failure after the statement');
    }
    return result;
  }

  const core: SqliteCreditsD1Core = { calls, run, serial, arrive };

  return {
    raw,
    calls,
    failNext(fault: InjectedFault) {
      pending.push(fault);
    },
    holdReads(marker: string, arrivals: number) {
      let open: () => void = () => undefined;
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      hold = { marker, arrivals, seen: 0, open, opened };
    },
    prepare: (query: string) => new Statement(core, query),
    batch: (statements: D1PreparedStatement[]) =>
      serial(() => {
        calls.push(
          statements.map((statement) =>
            statement instanceof Statement ? statement.text() : '',
          ),
        );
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
        const fault = pending[0];
        if (
          fault !== undefined &&
          fault.kind === 'batch' &&
          statements.some(
            (statement) =>
              statement instanceof Statement && statement.matches(fault.marker),
          )
        ) {
          pending.shift();
          throw new Error('injected failure after the batch committed');
        }
        return results;
      }),
  };
}
