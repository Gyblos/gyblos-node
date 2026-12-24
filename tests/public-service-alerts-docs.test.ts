import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  GITHUB_RECHECK_FAILED,
  HEARTBEAT_FAILED,
  NETWORK_ROLLUP_FAILED,
} from '@gyblos/discovery-index/constants';
import { DATED_NOTE, UNAVAILABLE } from '@gyblos/explorer/constants';
import {
  COLLECTOR_AGGREGATION_FAILED,
  COLLECTOR_CHAIN_INDEX_FAILED,
  COLLECTOR_NETWORK_INVALID,
} from '@gyblos/metrics-collector/constants';

const RUNBOOK = new URL('../docs/public-service-alerts.md', import.meta.url);

const ENDPOINTS = [
  'https://discovery.gyblos.com/v1/health',
  'https://discovery-mainnet.gyblos.com/v1/health',
  'https://collector.gyblos.com/v1/health',
  'https://collector-mainnet.gyblos.com/v1/health',
  'https://explorer.gyblos.com',
  'https://explorer.gyblos.com/sellers',
  'https://docs.gyblos.com/en',
  'https://na1.relay.gyblos.com/healthz',
  'https://na2.relay.gyblos.tech/healthz',
  'https://gyblos.com/install.sh',
] as const;

const PROBLEM_CODES = [
  COLLECTOR_AGGREGATION_FAILED,
  COLLECTOR_CHAIN_INDEX_FAILED,
  COLLECTOR_NETWORK_INVALID,
  HEARTBEAT_FAILED,
  NETWORK_ROLLUP_FAILED,
  GITHUB_RECHECK_FAILED,
  'discovery run failed',
  'discovery run problems',
] as const;

const REQUIRED = [
  'UptimeRobot',
  'Free (5-minute checks)',
  'Solo (60-second checks)',
  'follow redirects',
  '#!/bin/sh',
  'Cloudflare Workers Logs Monitors',
  'logs.workersLogs',
  'read-only',
  '`<primary>`',
  '`<backup>`',
  'Keyword not exists (alert when missing)',
  'Keyword exists (alert when present)',
  'mainnet only',
  'request time',
  'health endpoints do not prove the crons ran',
  'aggregatedAt',
  'index.updatedAt',
  'coveredSlots',
  'coveredSlots < expectedSlots',
  'expectedSlots',
  'Sellers and models as of',
  'Source unavailable',
  'UDP 7842',
  'founder',
] as const;

void test('the public service alert runbook covers every endpoint, problem code and operating limit', async () => {
  const text = await readFile(RUNBOOK, 'utf8');
  for (const endpoint of ENDPOINTS)
    assert.ok(text.includes(endpoint), endpoint);
  const rowNine = text.split('\n').find((line) => line.startsWith('| 9'));
  assert.ok(rowNine?.includes('https://explorer.gyblos.com/sellers'));
  assert.equal(
    (text.match(/Keyword not exists \(alert when missing\)/g) ?? []).length,
    9,
  );
  assert.equal(
    (text.match(/Keyword exists \(alert when present\)/g) ?? []).length,
    2,
  );
  for (const code of PROBLEM_CODES) assert.ok(text.includes(code), code);
  const normalized = text.replace(/\s+/g, ' ');
  for (const required of REQUIRED)
    assert.ok(normalized.includes(required), required);
});

void test('the public service alert runbook keeps account-specific alert material out of the repository', async () => {
  const text = await readFile(RUNBOOK, 'utf8');
  assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  assert.doesNotMatch(
    text,
    /hooks\.slack\.com|discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org/,
  );
  assert.doesNotMatch(text, /\b[0-9a-f]{32,}\b/i);
});

void test('the explorer pages still show the texts the uptime monitors look for', async () => {
  const runbook = await readFile(RUNBOOK, 'utf8');
  const keyword = (row: number) =>
    new RegExp(`^\\| ${row} .*Keyword[^:]*: \`([^\`]+)\``, 'm').exec(
      runbook,
    )?.[1];
  assert.equal(keyword(9), DATED_NOTE);
  assert.ok(UNAVAILABLE.startsWith(keyword(10) ?? 'missing'));
  const [sellers, note, home] = await Promise.all(
    ['app/sellers/page.tsx', 'components/ui.tsx', 'app/page.tsx'].map((path) =>
      readFile(new URL(`../apps/explorer/${path}`, import.meta.url), 'utf8'),
    ),
  );
  assert.match(sellers!, /<DatedNote snapshot=\{snapshot\} \/>/);
  assert.match(note!, /\{DATED_NOTE\} \{format\.zoned\(snapshot\.datedAt\)\}/);
  assert.doesNotMatch(home!, /DatedNote/);
});
