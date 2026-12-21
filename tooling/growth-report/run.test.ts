import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { wranglerLaunch } from '@gyblos/discovery-index/wrangler-d1';

import { GROWTH_SOURCES } from './constants';
import { buildReport } from './metrics';
import { runGrowthReport } from './run';
import {
  SCENARIO_CLAIMS,
  SCENARIO_EXCLUSIONS_FILE,
  SCENARIO_FREE_USES,
  SCENARIO_LINKS,
  SCENARIO_NOW,
  SCENARIO_RECEIPTS,
  SCENARIO_SQL_ONLY_FREE_USES,
  SCENARIO_SQL_ONLY_RECEIPTS,
  scenarioInputs,
  SELLER_ONE,
  weekAt,
  type ScenarioReceipt,
} from './synthetic-scenario';

const REPO = fileURLToPath(new URL('../../', import.meta.url));
const MIGRATION_DIRS = {
  collector: 'apps/metrics-collector/migrations',
  buyerAuth: 'apps/buyer-auth/migrations',
  credits: 'apps/free-credits/migrations',
  discovery: 'apps/discovery-index/migrations',
} as const;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

type Source = keyof typeof MIGRATION_DIRS;

const sqlText = (value: string | null) =>
  value === null ? 'NULL' : `'${value.replaceAll("'", "''")}'`;

function wrangler(
  source: Source,
  persistTo: string,
  args: readonly string[],
  configPath: string | undefined,
) {
  const db = GROWTH_SOURCES[source];
  const launch = wranglerLaunch(process.platform, process.execPath, [
    'd1',
    'execute',
    db.database,
    '--local',
    '--persist-to',
    persistTo,
    ...('env' in db ? ['--env', db.env] : []),
    ...(configPath === undefined ? [] : ['--config', configPath]),
    ...args,
  ]);
  return execFileSync(launch.file, [...launch.args], {
    cwd: join(REPO, db.app),
    env: { ...process.env, WRANGLER_SEND_METRICS: 'false' },
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  });
}

function migrate(
  source: Source,
  home: string,
  persistTo: string,
  config: string | undefined,
) {
  const dir = join(REPO, MIGRATION_DIRS[source]);
  const sql = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => readFileSync(join(dir, name), 'utf8'))
    .join('\n');
  const file = join(home, `${source}-migrations.sql`);
  writeFileSync(file, sql);
  wrangler(source, persistTo, ['--file', file], config);
}

function execute(
  source: Source,
  persistTo: string,
  sql: string,
  config: string | undefined,
) {
  wrangler(source, persistTo, ['--command', sql], config);
}

function creditsConfig(home: string) {
  const path = join(home, 'credits.wrangler.json');
  writeFileSync(
    path,
    JSON.stringify({
      name: 'gyblos-credits',
      d1_databases: [
        {
          binding: 'CREDITS_DB',
          database_name: GROWTH_SOURCES.credits.database,
          database_id: '00000000-0000-4000-8000-000000000001',
        },
      ],
    }),
  );
  return path;
}

function receiptRow(row: ScenarioReceipt, index: number) {
  const at = weekAt(row.week) + HOUR_MS;
  const digest = index.toString(16).padStart(2, '0').repeat(32);
  return `INSERT INTO collector_receipts (receipt_key, seller_node_id, buyer_node_id, request_id, seller_digest, fingerprint, status, version, paid, owner, model_id, reasoning, engine_kind, streaming, outcome, input_tokens, output_tokens, amount_atomic, fee_atomic, payer, seller_received_at, total_ms, receipt_json, inserted_at, updated_at) VALUES ('receipt-${index}', '${row.seller}', '${row.buyer}', 'request-${index}', '${digest}', '${digest}', ${sqlText(row.status ?? 'bilateral')}, 1, ${row.paid ? 1 : 0}, 'owner', 'model', 'none', 'ollama', 0, ${sqlText(row.outcome ?? 'completed')}, 1, 1, '0', '0', ${sqlText(row.payer)}, ${at}, 100, '{}', ${at}, ${at});`;
}

function seed(home: string, persistTo: string, creditsPath: string) {
  migrate('collector', home, persistTo, undefined);
  migrate('buyerAuth', home, persistTo, undefined);
  migrate('credits', home, persistTo, creditsPath);
  migrate('discovery', home, persistTo, undefined);

  const receipts = [...SCENARIO_RECEIPTS, ...SCENARIO_SQL_ONLY_RECEIPTS];
  execute(
    'collector',
    persistTo,
    receipts.map((row, index) => receiptRow(row, index)).join('\n'),
    undefined,
  );

  execute(
    'buyerAuth',
    persistTo,
    SCENARIO_LINKS.map(
      (link, index) =>
        `INSERT INTO buyer_sessions (digest, node, account, expiry) VALUES ('digest-${index}', '${link.node}', '${link.account}', ${SCENARIO_NOW + DAY_MS});`,
    ).join('\n'),
    undefined,
  );

  const uses = [...SCENARIO_FREE_USES, ...SCENARIO_SQL_ONLY_FREE_USES];
  const accounts = [...new Set(uses.map((row) => row.account))];
  const grant = (account: string) => `grant-${account}`;
  const credits = [
    ...accounts.map(
      (account) =>
        `INSERT INTO credit_grants (id, buyer, budget_tokens, remaining_tokens, expires_at, created_at) VALUES ('${grant(account)}', 'SyntheticBuyer${account}', 1000, 1000, ${SCENARIO_NOW + DAY_MS}, ${weekAt(0)});`,
    ),
    ...accounts.map(
      (account) =>
        `INSERT INTO credit_claims (github_user_id, grant_id, claimed_day, created_at) VALUES (${account}, '${grant(account)}', '2026-11-02', ${weekAt(0)});`,
    ),
    ...uses.map((row, index) => {
      const at = weekAt(row.week) + HOUR_MS;
      const state = row.state ?? 'reported';
      const actual = state === 'reported' ? 10 : 'NULL';
      return `INSERT INTO credit_reservations (id, grant_id, seller, reserved_tokens, actual_tokens, state, created_at, updated_at) VALUES ('use-${index}', '${grant(row.account)}', '${SELLER_ONE}', 10, ${actual}, '${state}', ${at}, ${at});`;
    }),
  ];
  execute('credits', persistTo, credits.join('\n'), creditsPath);

  execute(
    'discovery',
    persistTo,
    SCENARIO_CLAIMS.map(
      (claim) =>
        `INSERT INTO discovery_github_claims (node_id, account, issued_at, state) VALUES ('${claim.node}', '${claim.account}', ${weekAt(0)}, '${claim.state ?? 'verified'}');`,
    ).join('\n'),
    undefined,
  );
}

void test('the command reads the four local D1 databases and reports the scenario', () => {
  const home = mkdtempSync(join(tmpdir(), 'cc-growth-report-'));
  try {
    const persistTo = join(home, 'persist');
    const credits = creditsConfig(home);
    seed(home, persistTo, credits);
    const exclusions = join(home, 'exclusions.json');
    writeFileSync(exclusions, JSON.stringify(SCENARIO_EXCLUSIONS_FILE));

    const report = runGrowthReport({
      env: {
        GYBLOS_GROWTH_EXCLUSIONS: exclusions,
        GYBLOS_GROWTH_CREDITS_CONFIG: credits,
      },
      now: SCENARIO_NOW,
      repoRoot: REPO,
      target: { kind: 'local', persistTo },
    });

    assert.deepEqual(report, buildReport(scenarioInputs()));
    assert.deepEqual(report.milestones.developers, { accounts: 3, nodes: 3 });
    assert.equal(report.milestones.independentSellers, 1);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
