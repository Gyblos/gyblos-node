import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { wranglerLaunch } from '@gyblos/discovery-index/wrangler-d1';

import { GROWTH_ERRORS, GROWTH_REPORT } from './constants';
import { GrowthReportError } from './errors';

export interface D1Source {
  app: string;
  database: string;
  env?: string;
  config?: string;
}

export type D1Target =
  { kind: 'remote' } | { kind: 'local'; persistTo: string };

export type WranglerRun = (
  file: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
) => string;

const SELECT_ONLY = /^select\b/i;
const NOT_READ =
  /\b(?:insert|update|delete|drop|alter|create|replace|pragma|attach|detach|vacuum|reindex|truncate|begin|commit|rollback)\b/i;

export function assertReadOnlySql(sql: string): string {
  const body = sql.trim().replace(/;$/, '').trim();
  if (!SELECT_ONLY.test(body) || body.includes(';') || NOT_READ.test(body))
    throw new GrowthReportError(GROWTH_ERRORS.readOnly);
  return sql;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function parseD1Rows(text: string): Record<string, unknown>[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new GrowthReportError(GROWTH_ERRORS.wranglerOutput);
  }
  if (!Array.isArray(parsed))
    throw new GrowthReportError(GROWTH_ERRORS.wranglerOutput);
  const rows: Record<string, unknown>[] = [];
  for (const statement of parsed) {
    if (!isRecord(statement) || !Array.isArray(statement.results))
      throw new GrowthReportError(GROWTH_ERRORS.wranglerOutput);
    for (const row of statement.results) {
      if (!isRecord(row))
        throw new GrowthReportError(GROWTH_ERRORS.wranglerOutput);
      rows.push(row);
    }
  }
  return rows;
}

export const runWrangler: WranglerRun = (file, args, options) =>
  execFileSync(file, [...args], {
    cwd: options.cwd,
    env: options.env,
    maxBuffer: GROWTH_REPORT.maxWranglerOutputBytes,
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  });

function wranglerArgs(source: D1Source, sql: string, target: D1Target) {
  return [
    'd1',
    'execute',
    source.database,
    ...(target.kind === 'remote'
      ? ['--remote']
      : ['--local', '--persist-to', target.persistTo]),
    ...(source.env === undefined ? [] : ['--env', source.env]),
    ...(source.config === undefined ? [] : ['--config', source.config]),
    '--json',
    '--command',
    sql,
  ];
}

export function d1Rows(
  source: D1Source,
  sql: string,
  target: D1Target,
  run: WranglerRun | undefined,
  repoRoot: string,
): Record<string, unknown>[] {
  assertReadOnlySql(sql);
  const launch = wranglerLaunch(
    process.platform,
    process.execPath,
    wranglerArgs(source, sql, target),
  );
  const env = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => name !== 'CLOUDFLARE_ENV'),
    ),
    WRANGLER_SEND_METRICS: 'false',
    WRANGLER_WRITE_LOGS: 'false',
  };
  let output: string;
  try {
    output = (run ?? runWrangler)(launch.file, launch.args, {
      cwd: join(repoRoot, source.app),
      env,
    });
  } catch {
    throw new GrowthReportError(GROWTH_ERRORS.wrangler);
  }
  return parseD1Rows(output);
}
