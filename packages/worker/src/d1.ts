import { drizzle } from 'drizzle-orm/sqlite-proxy';

export type D1Value = string | number | null;
export type D1Row = Record<string, unknown>;
export interface D1Result {
  meta: { changes: number };
  results?: D1Row[];
}
export interface D1PreparedStatement {
  bind(...values: D1Value[]): D1PreparedStatement;
  all(): Promise<{ results: D1Row[] }>;
  run(): Promise<D1Result>;
}
export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1Result[]>;
}
function parameter(value: unknown, label: string): D1Value {
  if (value === null || typeof value === 'string' || typeof value === 'number')
    return value;
  throw new TypeError(`Unexpected ${label} ORM parameter.`);
}
export function createD1Orm<TSchema extends Record<string, unknown>>(
  database: D1Database,
  schema: TSchema,
  label: string,
) {
  return drizzle(
    async (query: string, parameters: unknown[], method) => {
      const statement = database
        .prepare(query)
        .bind(...parameters.map((value) => parameter(value, label)));
      if (method === 'run') {
        await statement.run();
        return { rows: [] };
      }
      const { results } = await statement.all();
      const rows = results.map((row) => Object.values(row));
      return { rows: method === 'get' ? (rows[0] ?? []) : rows };
    },
    async (queries) => {
      const results = await database.batch(
        queries.map((query) =>
          database
            .prepare(query.sql)
            .bind(...query.params.map((value) => parameter(value, label))),
        ),
      );
      return results.map((result) => ({
        rows: (result.results ?? []).map((row) => Object.values(row)),
      }));
    },
    { schema },
  );
}
