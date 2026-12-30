import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmod,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname } from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  buyerDoctorReport,
  type BuyerDoctorProbes,
} from '@gyblos/buyer/buyer-doctor';
import { buyerProfile } from '@gyblos/buyer/profile-session';
import { ROLE_FILES, rolePathIn } from '@gyblos/config';
import { solanaChain } from '@gyblos/config/chain';
import { SOLANA_NETWORKS } from '@gyblos/config/network';
import { parseBuyerConfigToml } from '@gyblos/node/buyer-config-toml';
import { initializeBuyer } from '@gyblos/node/buyer-init';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import vector from '@gyblos/protocol/vectors/buyer-auth-v1.json' with { type: 'json' };

import { answers, home, owner, role } from './support/buyer-init';
import { session } from './support/buyer-session';

async function initializedHome(
  t: TestContext,
  maxUsdc = '0.01',
  modelId = answers().modelId,
) {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  await initializeBuyer(
    { ...answers(), maxUsdc, modelId },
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
    discovery: 'WARN',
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

void test('buyer doctor checks the active transport without reporting endpoint addresses', async (t) => {
  const { environment } = await initializedHome(t);
  const paths: string[] = [];
  const probe = probes({
    fetch: async (input) => {
      paths.push(input);
      return Response.json({ sellers: [], next: null, generatedAt: 1 });
    },
  });
  const report = await buyerDoctorReport(
    { ...environment, GYBLOS_BUYER_TRANSPORT: 'https' },
    { online: true },
    probe.value,
  );
  assert.equal(paths.length, 1);
  assert.equal(new URL(paths[0]!).searchParams.get('transport'), 'https');
  assert.ok(!JSON.stringify(report).includes(new URL(paths[0]!).origin));
});

void test('a home that cannot be checked is a failed home check, not a crash', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX file modes');
  const fixture = await initializedHome(t);
  await chmod(
    dirname(
      rolePathIn(fixture.environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig),
    ),
    0o755,
  );
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: false },
    probes().value,
  );
  assert.deepEqual(statuses(report), { home: 'FAIL' });
  assert.doesNotMatch(report.checks[0]!.message, /gyblos buyer init/);
  assert.match(report.checks[0]!.message, /only you can open/);
  const json = cli(fixture.environment, ['--json']);
  assert.equal(json.status, 1);
  assert.doesNotMatch(json.stderr, /BuyerInitError|\n\s+at /);
  const document = JSON.parse(json.stdout) as {
    ok: boolean;
    data: { checks: { check: string; status: string }[] };
  };
  assert.deepEqual(statuses(document.data), { home: 'FAIL' });
});

void test('buyer doctor does not move settings out of an old selection.json', async (t) => {
  const fixture = await initializedHome(t);
  const config = rolePathIn(
    fixture.environment,
    P2P_ROLES.BUYER,
    ROLE_FILES.buyerConfig,
  );
  const legacy = rolePathIn(
    fixture.environment,
    P2P_ROLES.BUYER,
    ROLE_FILES.buyerSelectionLegacy,
  );
  await writeFile(
    legacy,
    JSON.stringify(parseBuyerConfigToml(await readFile(config, 'utf8'))),
    { mode: 0o600 },
  );
  await rm(config);
  const before = (await readdir(dirname(config))).sort();
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: false },
    probes().value,
  );
  assert.deepEqual((await readdir(dirname(config))).sort(), before);
  const check = report.checks.find((item) => item.check === 'config');
  assert.equal(check?.status, 'FAIL');
  assert.match(check?.message ?? '', /selection\.json/);
  assert.match(check?.message ?? '', /gyblos buyer login/);
});

void test('a saved GitHub session counts as signed in only while it can still be renewed', async (t) => {
  const fixture = await initializedHome(t);
  await buyerProfile(
    fixture.environment,
    vector.buyerNodeId,
    [vector.key],
    () => vector.now,
  ).login(session, true);
  const at = async (time: number) =>
    statuses(
      await buyerDoctorReport(
        fixture.environment,
        { online: false },
        probes({ now: () => time }).value,
      ),
    )['sign-in'];
  assert.equal(await at(vector.now), 'OK');
  assert.equal(await at(session.refreshExpiresAt), 'WARN');
});

void test('an index that lists no seller for the model is a warning', async (t) => {
  const fixture = await initializedHome(t);
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: true },
    probes().value,
  );
  assert.equal(statuses(report).discovery, 'WARN');
  const check = report.checks.find((item) => item.check === 'discovery');
  assert.match(check?.message ?? '', /gyblos buyer sellers --model <id>/);
});

void test('a model ID the index cannot look up is named as the cause, and no request is sent', async (t) => {
  const fixture = await initializedHome(t, '0.01', ' custom model ');
  const probe = probes();
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: true },
    probe.value,
  );
  const check = report.checks.find((item) => item.check === 'discovery');
  assert.equal(check?.status, 'FAIL');
  assert.match(check?.message ?? '', /model ID/);
  assert.doesNotMatch(check?.message ?? '', /could not be read/);
  assert.match(check?.message ?? '', /gyblos buyer sellers --model <id>/);
  assert.ok(!probe.calls.includes('fetch sellers'));
});

void test('a balance below the per-answer maximum fails, since a seller may need that much to open', async (t) => {
  const fixture = await initializedHome(t, '0.5');
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: true },
    probes({ usdc: async () => '400000' }).value,
  );
  assert.equal(statuses(report).usdc, 'FAIL');
});

void test('with free answers only, a role RPC that does not answer and an unreadable balance are warnings', async (t) => {
  const fixture = await initializedHome(t, '0');
  const report = await buyerDoctorReport(
    fixture.environment,
    { online: true },
    probes({
      genesis: async () => {
        throw new Error('synthetic RPC failure');
      },
      usdc: async () => null,
    }).value,
  );
  assert.equal(statuses(report).rpc, 'WARN');
  assert.equal(statuses(report).usdc, 'WARN');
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
