import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { runCli, type CliContext } from '@gyblos/node-app/cli';

import { scenario } from './support/doctor-fixture';
import { inDirectory, run as initRun } from './support/init-fixture';
import { fakeSystem, readySeller } from './support/service-cli';
import {
  daemonReady,
  installUnit,
  system,
  withHome,
} from './support/status-fixture';
import {
  ACCOUNT,
  GIST,
  verifyRun,
  view,
  withKeyedHome,
  world,
} from './support/verify-github-fixture';

async function run(
  args: string[],
  context: Omit<CliContext, 'stdout' | 'stderr'>,
) {
  let stdout = '';
  let stderr = '';
  const code = await runCli(args, {
    ...context,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
  });
  return { code, stdout, stderr };
}

function document(output: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(output);
  assert.ok(parsed !== null && typeof parsed === 'object');
  assert.equal((output.match(/"ok":/g) ?? []).length, 1);
  return parsed as Record<string, unknown>;
}

const payload = (output: string) =>
  document(output).data as Record<string, unknown>;

const text = (value: unknown) => JSON.stringify(value);

const respond = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

void test('seller service uninstall --json reports an absent service as data', () =>
  scenario({}, async (runFixture) => {
    const { system: fake } = fakeSystem(runFixture);
    const result = await run(
      ['seller', 'service', 'uninstall', '--dry-run', '--json'],
      {
        env: { GYBLOS_HOME: runFixture.home },
        cwd: runFixture.root,
        service: fake,
      },
    );
    assert.equal(result.code, 0, result.stdout);
    const data = payload(result.stdout);
    assert.equal(data.command, 'uninstall');
    assert.equal(data.installed, false);
  }));

void test('seller service install --json keeps child commands off stdout', () =>
  scenario({}, async (runFixture) => {
    await readySeller(runFixture);
    const calls: unknown[] = [];
    const { system: fake } = fakeSystem(runFixture);
    const result = await run(['seller', 'service', 'install', '--json'], {
      env: { GYBLOS_HOME: runFixture.home },
      cwd: runFixture.root,
      service: {
        ...fake,
        run: async (_argv: readonly string[], options?: unknown) => {
          calls.push(options);
          return 0;
        },
      },
      doctor: { tokenizer: async () => undefined },
    });
    assert.equal(result.code, 0, result.stdout);
    assert.ok(calls.length > 0);
    for (const options of calls) assert.deepEqual(options, { quiet: true });
    document(result.stdout);
  }));

void test('seller service install --json sends a rejected value to a usage failure', () =>
  scenario({}, async (runFixture) => {
    const { system: fake } = fakeSystem(runFixture);
    const result = await run(
      ['seller', 'service', 'install', '--memory', '1M', '--json'],
      {
        env: { GYBLOS_HOME: runFixture.home },
        cwd: runFixture.root,
        service: fake,
      },
    );
    assert.equal(result.code, 1);
    const resultDocument = document(result.stdout);
    assert.equal(resultDocument.ok, false);
    assert.equal(resultDocument.code, 'CLI_USAGE');
    assert.equal(
      (resultDocument.detail as Record<string, unknown>).code,
      'SERVICE_MEMORY_TOO_LOW',
    );
  }));

void test('seller rpc --json shows only the origin and keeps the human line', () =>
  withHome(async (home) => {
    const result = await run(['seller', 'rpc', '--json'], {
      env: { GYBLOS_HOME: home.home },
      cwd: home.root,
    });
    assert.equal(result.code, 0, result.stdout);
    const data = payload(result.stdout);
    assert.equal(data.rpc, 'https://rpc.example.com');
    assert.equal(result.stdout.includes(home.home), false);
    const human = await run(['seller', 'rpc'], {
      env: { GYBLOS_HOME: home.home },
      cwd: home.root,
    });
    assert.match(human.stdout, /^This seller uses /);
    assert.throws(() => JSON.parse(human.stdout));
  }));

void test('seller rpc --help --json still writes one document', () =>
  withHome(async (home) => {
    const result = await run(['seller', 'rpc', '--help', '--json'], {
      env: { GYBLOS_HOME: home.home },
      cwd: home.root,
    });
    assert.equal(result.code, 0);
    assert.ok(result.stdout.length > 0);
    document(result.stdout);
  }));

void test('a seller name of --json stays a human run', () =>
  withHome(
    async (home) => {
      const result = await run(['seller', 'name', '--', '--json'], {
        env: { GYBLOS_HOME: home.home },
        cwd: home.root,
      });
      assert.equal(result.code, 1);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /SELLER_ROLE_MISSING/);
    },
    { role: false },
  ));

void test('seller status --json reports a legacy service', () =>
  withHome(async (home) => {
    await installUnit(home);
    await daemonReady(home);
    await writeFile(
      join(home.account, '.config/systemd/user/gyblos-seller.service'),
      'ExecStart=node --import tsx apps/node/src/main.ts\n',
    );
    const result = await run(['seller', 'status', '--json'], {
      env: { GYBLOS_HOME: home.home },
      cwd: home.root,
      status: system(home),
    });
    assert.equal(result.code, 0, result.stdout);
    assert.equal(payload(result.stdout).legacyService, true);
  }));

void test('seller rpc set --json refuses a plain http remote URL as a usage failure', () =>
  withHome(async (home) => {
    const result = await run(['seller', 'rpc', 'set', '--json'], {
      env: {
        GYBLOS_HOME: home.home,
        GYBLOS_RPC_URL: 'http://rpc.example.com/?api-key=secret',
      },
      cwd: home.root,
    });
    assert.equal(result.code, 1);
    assert.equal(result.stdout.includes('secret'), false);
    const resultDocument = document(result.stdout);
    assert.equal(resultDocument.code, 'CLI_USAGE');
    assert.equal(
      (resultDocument.detail as Record<string, unknown>).code,
      'RPC_INVALID_URL',
    );
  }));

void test('seller rpc --json without a role is a failure document', () =>
  withHome(
    async (home) => {
      const result = await run(['seller', 'rpc', '--json'], {
        env: { GYBLOS_HOME: home.home },
        cwd: home.root,
      });
      assert.equal(result.code, 1);
      assert.equal(document(result.stdout).code, 'CLI_CONFIG_MISSING');
    },
    { role: false },
  ));

void test('seller init --json writes the offer as data and still writes the file', () =>
  inDirectory(async (directory) => {
    const result = await initRun(directory, ['--json']);
    assert.equal(result.code, 0, result.stdout);
    const data = payload(result.stdout);
    assert.equal(data.path, join(directory, 'config.toml'));
    assert.deepEqual(data.offer, {
      engine: 'ollama',
      model: 'qwen3:0.6b',
      url: 'http://127.0.0.1:11435',
    });
    assert.deepEqual(data.discovery, { publish: false });
    assert.match(
      await readFile(join(directory, 'config.toml'), 'utf8'),
      /version = 1/,
    );
  }));

void test('seller init --json reports an existing file as a usage failure', () =>
  inDirectory(async (directory) => {
    await initRun(directory, []);
    const result = await initRun(directory, ['--json']);
    assert.equal(result.code, 1);
    const resultDocument = document(result.stdout);
    assert.equal(resultDocument.code, 'CLI_USAGE');
    assert.equal(
      (resultDocument.detail as Record<string, unknown>).code,
      'INIT_FILE_EXISTS',
    );
  }));

void test('seller init --json never asks a terminal question', () =>
  inDirectory(async (directory) => {
    const result = await initRun(directory, ['--json'], {
      answers: ['anthropic', ''],
    });
    assert.equal(result.code, 0, result.stdout);
    assert.deepEqual(result.questions, []);
    const offer = payload(result.stdout).offer as Record<string, unknown>;
    assert.equal(offer.engine, 'ollama');
  }));

void test('seller name --json refuses a reserved name as a usage failure', () =>
  withKeyedHome(async (home) => {
    const result = await run(['seller', 'name', 'gyblos', '--json'], {
      env: { GYBLOS_HOME: home.home },
      cwd: home.root,
    });
    assert.equal(result.code, 1);
    assert.equal(document(result.stdout).code, 'CLI_USAGE');
  }));

void test('seller name --json writes the accepted name as data', () =>
  withKeyedHome(async (home) => {
    const result = await run(['seller', 'name', 'Ada', '--json'], {
      env: { GYBLOS_HOME: home.home },
      cwd: home.root,
      fetch: async () => respond({ ok: true, name: 'Ada' }),
    });
    assert.equal(result.code, 0, result.stdout);
    const data = payload(result.stdout);
    assert.equal(data.name, 'Ada');
    assert.equal(data.cleared, false);
    assert.equal(data.nodeId, home.nodeId);
  }));

void test('seller verify github --status --json writes the claim as data', () =>
  withKeyedHome(async (home) => {
    const result = await verifyRun(
      home,
      ['github', '--status', '--json'],
      world({ claim: view(home.nodeId) }),
    );
    assert.equal(result.code, 0, result.stdout);
    const data = payload(result.stdout);
    assert.equal(data.nodeId, home.nodeId);
    assert.deepEqual(data.claim, {
      account: ACCOUNT,
      gist: { account: ACCOUNT, id: GIST },
      state: 'verified',
      reason: null,
      checkedAt: '2027-01-15T08:00:00Z',
      verifiedAt: '2027-01-15T08:00:00Z',
    });
  }));

void test('seller verify github --json rejects a malformed command as a usage failure', () =>
  withKeyedHome(async (home) => {
    const result = await verifyRun(home, ['github', '--json'], world());
    assert.equal(result.code, 1);
    assert.equal(document(result.stdout).code, 'CLI_USAGE');
  }));

void test('seller register --json without a role is a failure document', () =>
  withHome(
    async (home) => {
      const result = await run(['seller', 'register', '--json'], {
        env: { GYBLOS_HOME: home.home },
        cwd: home.root,
        fetch: async () => {
          throw new TypeError('no network');
        },
      });
      assert.equal(result.code, 1);
      assert.equal(document(result.stdout).code, 'CLI_CONFIG_MISSING');
      assert.equal(text(result.stdout).includes(home.home), false);
    },
    { role: false },
  ));
