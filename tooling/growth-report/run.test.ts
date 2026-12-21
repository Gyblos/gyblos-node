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

import { PUBLIC_RECEIPT_STATUSES } from '@gyblos/core/constants';
import type { PublicReceiptEntry } from '@gyblos/core/public-receipts';
import { wranglerLaunch } from '@gyblos/discovery-index/wrangler-d1';
import { receiptRow as collectorReceiptRow } from '@gyblos/metrics-collector/storage-d1-rows';
import {
  OFFER_PRICING_KINDS,
  RECEIPT_OUTCOMES,
} from '@gyblos/protocol/constants';
import { publicAddressFromHex } from '@gyblos/protocol/public-validation';
import { verifyReceiptV2 } from '@gyblos/protocol/receipt-v2';
import golden from '@gyblos/protocol/vectors/receipt-v2.json' with { type: 'json' };

import { GROWTH_SOURCES } from './constants';
import { buildReport } from './metrics';
import { runGrowthReport } from './run';
import {
  SCENARIO_CLAIMS,
  SCENARIO_EXCLUSIONS_FILE,
  SCENARIO_FREE_MODEL,
  SCENARIO_FREE_USES,
  SCENARIO_GEMMA,
  SCENARIO_GRANTEES,
  SCENARIO_LINKS,
  SCENARIO_LLAMA,
  SCENARIO_NOW,
  SCENARIO_OFFERS,
  SCENARIO_PRICED_RECEIPTS,
  SCENARIO_RECEIPTS,
  SCENARIO_REFERENCES,
  SCENARIO_SQL_ONLY_FREE_USES,
  SCENARIO_SQL_ONLY_RECEIPTS,
  scenarioInputs,
  SELLER_ONE,
  weekAt,
  type ScenarioPricedReceipt,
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

type CollectorReceiptRow = ReturnType<typeof collectorReceiptRow>;

function insertSql(row: CollectorReceiptRow): string {
  const entries = Object.entries(row);
  const columns = entries.map(([name]) =>
    name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
  );
  const values = entries.map(([, value]) =>
    value === null
      ? 'NULL'
      : typeof value === 'number'
        ? String(value)
        : sqlText(value),
  );
  return `INSERT INTO collector_receipts (${columns.join(', ')}) VALUES (${values.join(', ')});`;
}

async function pricedReceiptRow(row: ScenarioPricedReceipt, index: number) {
  const at = weekAt(row.week) + HOUR_MS;
  const digest = (index + 128).toString(16).padStart(2, '0').repeat(32);
  const goldenCase =
    golden.cases.find((item) => item.name === 'paid-first-interval') ??
    assert.fail('paid golden receipt missing');
  const verified = await verifyReceiptV2(goldenCase.receipt);
  const seller = verified.seller.record;
  if (seller.pricing.kind !== OFFER_PRICING_KINDS.PAID)
    assert.fail('golden receipt is not paid');
  const entry: PublicReceiptEntry = {
    key: `priced-${index}`,
    sellerDigest: digest,
    buyerDigest: null,
    fingerprint: digest,
    status: PUBLIC_RECEIPT_STATUSES.SELLER_ONLY,
    version: seller.version,
    paid: row.paid !== false,
    receipt: {
      seller: {
        ...verified.seller,
        record: {
          ...seller,
          sellerNodeId: row.seller,
          buyerNodeId: row.buyer,
          selection: { ...seller.selection, modelId: row.model },
          outcome: RECEIPT_OUTCOMES.COMPLETED,
          timing: { ...seller.timing, receivedAt: at },
          channel: { ...seller.channel, payer: row.payer },
          pricing: {
            ...seller.pricing,
            prices: {
              ...seller.pricing.prices,
              outputAtomicPerMtok: row.outputAtomic,
            },
          },
        },
      },
    },
  };
  return insertSql(collectorReceiptRow(entry, at));
}

function offerRows() {
  const issued = SCENARIO_NOW - DAY_MS;
  const nodes = [...new Set(SCENARIO_OFFERS.map((offer) => offer.node))];
  return nodes.flatMap((node) => {
    const offers = SCENARIO_OFFERS.filter((offer) => offer.node === node);
    const state = offers[0]?.state ?? 'live';
    const expiry =
      state === 'expired' ? SCENARIO_NOW - HOUR_MS : SCENARIO_NOW + DAY_MS;
    const digest = `digest-${node.slice(0, 8)}`;
    const hash = `content-${node.slice(0, 8)}`;
    const rows = [
      `INSERT INTO discovery_catalogs (node_id, owner, sequence, issued_at, expires_at, digest, signed_json) VALUES ('${node}', 'owner', 1, ${issued}, ${expiry}, '${digest}', '{}');`,
      `INSERT INTO discovery_presence (node_id, sequence, issued_at, expires_at, catalog_digest, signed_json) VALUES ('${node}', 1, ${issued}, ${expiry}, '${digest}', '{}');`,
      `INSERT INTO discovery_catalog_periods (node_id, first_sequence, content_hash, owner, started_at, last_sequence, last_published_at, expires_at) VALUES ('${node}', 1, '${hash}', 'owner', ${issued}, 1, ${issued}, ${expiry});`,
    ];
    if (state === 'withdrawn')
      rows.push(
        `INSERT INTO discovery_withdrawals (node_id, sequence, issued_at, expires_at, catalog_digest, signed_json) VALUES ('${node}', 2, ${issued}, ${SCENARIO_NOW + DAY_MS}, '${digest}', '{}');`,
      );
    offers.forEach((offer, position) =>
      rows.push(
        `INSERT INTO discovery_offer_items (content_hash, position, model_id, context_tokens, reasoning, input_atomic, output_atomic, unit, network, asset) VALUES ('${hash}', ${position}, '${offer.model}', 8192, 'none', '0', '${offer.outputAtomic}', 'token', 'solana', 'usdc');`,
      ),
    );
    return rows;
  });
}

async function seed(home: string, persistTo: string, creditsPath: string) {
  migrate('collector', home, persistTo, undefined);
  migrate('buyerAuth', home, persistTo, undefined);
  migrate('credits', home, persistTo, creditsPath);
  migrate('discovery', home, persistTo, undefined);

  const receipts = [...SCENARIO_RECEIPTS, ...SCENARIO_SQL_ONLY_RECEIPTS];
  const pricedRows = await Promise.all(
    SCENARIO_PRICED_RECEIPTS.map((row, index) => pricedReceiptRow(row, index)),
  );
  execute(
    'collector',
    persistTo,
    [
      ...receipts.map((row, index) => receiptRow(row, index)),
      ...pricedRows,
    ].join('\n'),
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
    ...SCENARIO_GRANTEES.map(
      ({ account, node }) =>
        `INSERT INTO credit_grants (id, buyer, budget_usd_micros, remaining_usd_micros, expires_at, created_at) VALUES ('${grant(account)}', '${publicAddressFromHex(node)}', 1000, 1000, ${SCENARIO_NOW + DAY_MS}, ${weekAt(0)});`,
    ),
    ...accounts.map(
      (account) =>
        `INSERT INTO credit_claims (github_user_id, grant_id, claimed_day, created_at) VALUES (${account}, '${grant(account)}', '2026-11-02', ${weekAt(0)});`,
    ),
    ...uses.map((row, index) => {
      const at = weekAt(row.week) + HOUR_MS;
      const state = row.state ?? 'reported';
      const actual = state === 'reported' ? (row.refunded ? 0 : 10) : 'NULL';
      return `INSERT INTO credit_reservations (id, grant_id, seller, model_id, input_usd_micros_per_million, output_usd_micros_per_million, reserved_usd_micros, actual_usd_micros, state, created_at, updated_at) VALUES ('use-${index}', '${grant(row.account)}', '${SELLER_ONE}', 'kimi-k3', 1000000, 2000000, 10, ${actual}, '${state}', ${at}, ${at});`;
    }),
  ];
  execute('credits', persistTo, credits.join('\n'), creditsPath);

  execute(
    'discovery',
    persistTo,
    [
      ...SCENARIO_CLAIMS.map(
        (claim) =>
          `INSERT INTO discovery_github_claims (node_id, account, issued_at, state) VALUES ('${claim.node}', '${claim.login}', ${weekAt(0)}, '${claim.state ?? 'verified'}');`,
      ),
      ...offerRows(),
    ].join('\n'),
    undefined,
  );
}

void test('the command reads the four local D1 databases and reports the scenario', async () => {
  const home = mkdtempSync(join(tmpdir(), 'cc-growth-report-'));
  try {
    const persistTo = join(home, 'persist');
    const credits = creditsConfig(home);
    await seed(home, persistTo, credits);
    const exclusions = join(home, 'exclusions.json');
    writeFileSync(exclusions, JSON.stringify(SCENARIO_EXCLUSIONS_FILE));

    const report = runGrowthReport({
      env: {
        GYBLOS_GROWTH_EXCLUSIONS: exclusions,
        GYBLOS_GROWTH_CREDITS_CONFIG: credits,
      },
      now: SCENARIO_NOW,
      repoRoot: REPO,
      references: SCENARIO_REFERENCES,
      target: { kind: 'local', persistTo },
    });

    assert.deepEqual(report, buildReport(scenarioInputs()));
    assert.deepEqual(report.milestones.developers, { accounts: 3, nodes: 3 });
    assert.equal(report.milestones.independentSellers, 1);

    const priceOf = (modelId: string) =>
      report.prices.find((row) => row.modelId === modelId);
    assert.deepEqual(priceOf(SCENARIO_LLAMA), {
      modelId: SCENARIO_LLAMA,
      listings: 2,
      listedLowest: 1_000_000n,
      listedMedian: 1_500_000n,
      reference: SCENARIO_REFERENCES[0],
      paidBuyers: 5,
      paidMedian: 1_000_000n,
    });
    assert.deepEqual(priceOf(SCENARIO_GEMMA), {
      modelId: SCENARIO_GEMMA,
      listings: 1,
      listedLowest: 1_500_000n,
      listedMedian: 1_500_000n,
      reference: SCENARIO_REFERENCES[1],
      paidBuyers: 4,
      paidMedian: null,
    });
    assert.equal(priceOf(SCENARIO_FREE_MODEL), undefined);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
