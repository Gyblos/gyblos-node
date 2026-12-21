import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  buyerDoctorReport,
  type BuyerDoctorProbes,
} from '@gyblos/buyer/buyer-doctor';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { answers, home, owner, role } from './support/buyer-init';

async function initializedHome(t: TestContext, maxUsdc = '0.01') {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc },
    { environment: fixture.environment, prepareRole: async () => role() },
  );
  const file = rolePathIn(
    fixture.environment,
    P2P_ROLES.BUYER,
    ROLE_FILES.roleConfig,
  );
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, JSON.stringify(role()), { mode: 0o600 });
  return fixture;
}

function probes(overrides: Partial<BuyerDoctorProbes> = {}) {
  const calls: string[] = [];
  const value: BuyerDoctorProbes = {
    genesis: async (url) => {
      calls.push(`genesis ${url}`);
      return solanaChain(SOLANA_NETWORKS.DEVNET).genesis;
    },
    usdc: async () => '1000000',
    sol: async () => '5000000',
    fetch: async (input) => {
      calls.push(
        `fetch ${new URL(input).pathname.endsWith('/sellers') ? 'sellers' : input}`,
      );
      return Response.json({ sellers: [], next: null, generatedAt: 1 });
    },
    now: () => 1,
    ...overrides,
  };
  return { calls, value };
}

const statuses = (report: { checks: { check: string; status: string }[] }) =>
  Object.fromEntries(report.checks.map((item) => [item.check, item.status]));

void test('buyer doctor without a buyer home fails the home check only', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: true },
    probes().value,
  );
  assert.deepEqual(statuses(report), { home: 'FAIL' });
  assert.match(report.checks[0]!.message, /gyblos buyer init/);
});

void test('offline buyer doctor reads only local files', async (t) => {
  const fixture = await initializedHome(t);
  const probe = probes();
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: false },
    probe.value,
  );
  assert.deepEqual(statuses(report), {
    home: 'OK',
    config: 'OK',
    'sign-in': 'WARN',
  });
  assert.deepEqual(probe.calls, []);
  assert.equal(report.network, SOLANA_NETWORKS.DEVNET);
  assert.equal(report.wallet, owner);
  assert.equal(report.usdcAtomic, null);
});

void test('a zero maximum is a warning that names the max command', async (t) => {
  const fixture = await initializedHome(t, '0');
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: false },
    probes().value,
  );
  const config = report.checks.find((item) => item.check === 'config');
  assert.equal(config?.status, 'WARN');
  assert.match(config?.message ?? '', /gyblos buyer max/);
});

void test('online buyer doctor checks the RPC network, the balances and the index, and never pays', async (t) => {
  const fixture = await initializedHome(t);
  const probe = probes();
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: true },
    probe.value,
  );
  assert.deepEqual(statuses(report), {
    home: 'OK',
    config: 'OK',
    'sign-in': 'WARN',
    rpc: 'OK',
    usdc: 'OK',
    sol: 'OK',
    discovery: 'OK',
  });
  assert.equal(report.usdcAtomic, '1000000');
  assert.equal(report.solLamports, '5000000');
  assert.deepEqual(probe.calls, [`genesis ${role().rpcUrl}`, 'fetch sellers']);
  assert.ok(
    report.checks.every((item) => !item.message.includes(role().rpcUrl)),
  );
});

void test('online buyer doctor fails a wrong network, a short balance and an unreadable index', async (t) => {
  const fixture = await initializedHome(t);
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: true },
    probes({
      genesis: async () => solanaChain(SOLANA_NETWORKS.MAINNET).genesis,
      usdc: async () => '9999',
      sol: async () => '0',
      fetch: async () => new Response('down', { status: 503 }),
    }).value,
  );
  const status = statuses(report);
  assert.equal(status.rpc, 'FAIL');
  assert.equal(status.usdc, 'FAIL');
  assert.equal(status.sol, 'WARN');
  assert.equal(status.discovery, 'FAIL');
  const usdc = report.checks.find((item) => item.check === 'usdc');
  assert.ok(usdc?.message.includes(owner));
});

void test('a balance between the floor and the deposit is a warning', async (t) => {
  const fixture = await initializedHome(t);
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: true },
    probes({ usdc: async () => '500000' }).value,
  );
  assert.equal(statuses(report).usdc, 'WARN');
});

function cli(environment: Record<string, string>, args: string[]) {
  return spawnSync(
    process.execPath,
    ['--import', 'tsx', 'apps/node/src/bin.ts', 'buyer', 'doctor', ...args],
    {
      env: {
        PATH: process.env.PATH,
        HOME: dirname(environment.GYBLOS_HOME ?? ''),
        ...environment,
      },
      encoding: 'utf8',
      input: '',
      timeout: 60_000,
    },
  );
}

void test('buyer doctor prints its checks offline and exits 0 when nothing fails', async (t) => {
  const fixture = await initializedHome(t);
  const result = cli(fixture.environment, []);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OK\s+home/);
  assert.match(result.stdout, /WARN\s+sign-in/);
  assert.match(result.stdout, /--online/);
  assert.match(result.stdout, /Result: READY/);
  const json = cli(fixture.environment, ['--json']);
  assert.equal(json.status, 0, json.stderr);
  const document = JSON.parse(json.stdout) as {
    ok: boolean;
    data: { command: string; online: boolean; checks: unknown[] };
  };
  assert.equal(document.ok, true);
  assert.equal(document.data.command, 'doctor');
  assert.equal(document.data.online, false);
  assert.equal(document.data.checks.length, 3);
});

void test('buyer doctor exits 1 without a buyer home and refuses unknown options', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const missing = cli(fixture.environment, []);
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /FAIL\s+home/);
  assert.match(missing.stdout, /Result: NOT READY/);
  const refused = cli(fixture.environment, ['--bogus']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Usage: gyblos buyer doctor \[--online\]/);
});
