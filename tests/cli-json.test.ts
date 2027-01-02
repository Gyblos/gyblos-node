import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runCli, type CliContext } from '@gyblos/node-app/cli';
import { main as tokenizerMain } from '@gyblos/node-app/tokenizer';
import { SELLER_LIMIT_CEILINGS } from '@gyblos/node/constants';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import {
  doctor,
  freeToml,
  scenario,
  withOllama,
} from './support/doctor-fixture';
import { BASE, exampleFiles } from './support/node-config-fixtures';
import { INVALID_FIXTURES } from './support/node-config-invalid';
import {
  daemonReady,
  installUnit,
  NOW,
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

const text = (value: unknown) => JSON.stringify(value);

function document(output: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(output);
  assert.ok(parsed !== null && typeof parsed === 'object');
  assert.equal((output.match(/"ok":/g) ?? []).length, 1);
  assert.equal((parsed as Record<string, unknown>).version, 1);
  return parsed as Record<string, unknown>;
}

const payload = (output: string) =>
  document(output).data as Record<string, unknown>;

async function withFile<T>(toml: string, use: (path: string) => Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-json-'));
  try {
    const path = join(directory, 'config.toml');
    await writeFile(path, toml);
    return await use(path);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const respond = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

void test('config validate --json writes one success document with effective settings', async () => {
  const [example] = exampleFiles();
  const result = await run(
    ['config', 'validate', '--config', example!.path, '--json'],
    { env: {}, cwd: process.cwd() },
  );
  assert.equal(result.code, 0, result.stdout);
  assert.equal(result.stderr, '');
  const resultDocument = document(result.stdout);
  assert.equal(resultDocument.ok, true);
  const data = payload(result.stdout);
  assert.ok(Array.isArray(data.effective));
  assert.ok(Array.isArray(data.secrets));
  assert.ok(Array.isArray(data.offers));
});

void test('config validate --json reports an invalid file with its issues and no file path', async () => {
  const [broken] = INVALID_FIXTURES;
  await withFile(broken!.toml, async (path) => {
    const result = await run(
      ['config', 'validate', '--config', path, '--json'],
      {
        env: {},
        cwd: process.cwd(),
      },
    );
    assert.equal(result.code, 1);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout.includes(path), false);
    const resultDocument = document(result.stdout);
    assert.equal(resultDocument.ok, false);
    assert.equal(resultDocument.code, 'CLI_CONFIG_INVALID');
    const detail = resultDocument.detail as Record<string, unknown>;
    assert.equal(detail.phase, 'file');
    assert.ok(Array.isArray(detail.issues) && detail.issues.length > 0);
    assert.ok(String(resultDocument.remediation).length > 0);
  });
});

void test('tokenizer --json writes one success document and keeps the human line', async () => {
  const documents: string[] = [];
  const code = await tokenizerMain(
    ['--json'],
    async () => undefined,
    (value) => void documents.push(value),
  );
  assert.equal(code, 0);
  assert.equal(documents.length, 1);
  assert.deepEqual(payload(documents[0]!), { tokenizer: 'verified' });
  const human: string[] = [];
  assert.equal(
    await tokenizerMain(
      [],
      async () => undefined,
      (value) => void human.push(value),
    ),
    undefined,
  );
  assert.deepEqual(human, ['Pinned tokenizer verified.\n']);
});

void test('tokenizer --model prepares the selected model profile', async () => {
  const models: Array<string | undefined> = [];
  const documents: string[] = [];
  const code = await tokenizerMain(
    ['--model', MODEL_IDS.QWEN3_6_35B_A3B, '--json'],
    async (modelId) => {
      models.push(modelId);
    },
    (value) => void documents.push(value),
  );
  assert.equal(code, 0);
  assert.deepEqual(models, [MODEL_IDS.QWEN3_6_35B_A3B]);
  assert.deepEqual(payload(documents[0]!), { tokenizer: 'verified' });
});

void test('tokenizer --json hides the failure behind one document', async () => {
  const documents: string[] = [];
  const code = await tokenizerMain(
    ['--json'],
    async () => {
      throw new Error('download failed at https://example.com/v2/KEY');
    },
    (value) => void documents.push(value),
  );
  assert.equal(code, 1);
  assert.equal(documents.length, 1);
  assert.equal(documents[0]!.includes('download failed'), false);
  const resultDocument = document(documents[0]!);
  assert.equal(resultDocument.ok, false);
  assert.equal(resultDocument.code, 'CLI_UNEXPECTED');
});

void test('doctor --json writes its checks as data and keeps the READY exit', () =>
  scenario({}, async (runFixture) => {
    await withOllama(runFixture);
    await writeFile(join(runFixture.root, 'config.toml'), freeToml(runFixture));
    const result = await doctor(runFixture, ['--json']);
    assert.equal(result.code, 0);
    const resultDocument = document(result.output);
    assert.equal(resultDocument.ok, true);
    const data = payload(result.output);
    assert.equal(data.ready, true);
    const checks = data.checks as Record<string, unknown>[];
    assert.ok(checks.length > 0);
    for (const check of checks) {
      assert.equal(typeof check.status, 'string');
      assert.equal(typeof check.check, 'string');
      assert.equal(typeof check.code, 'string');
    }
  }));

void test('doctor --json reports NOT READY as data and exits 1', () =>
  scenario({}, async (runFixture) => {
    const result = await doctor(runFixture, ['--json']);
    assert.equal(result.code, 1);
    assert.equal(document(result.output).ok, true);
    assert.equal(payload(result.output).ready, false);
  }));

void test('seller status --json writes the running seller as one document', () =>
  withHome(async (home) => {
    await daemonReady(home);
    await installUnit(home);
    const result = await run(['seller', 'status', '--json'], {
      env: { GYBLOS_HOME: home.home },
      cwd: home.root,
      status: system(home),
    });
    assert.equal(result.code, 0, result.stdout);
    const resultDocument = document(result.stdout);
    assert.equal(resultDocument.ok, true);
    const data = payload(result.stdout);
    assert.equal(data.result, 'RUNNING');
    assert.equal(data.nodeId, home.nodeId);
    assert.equal(result.stdout.includes(home.home), false);
  }));

void test('seller status --json gives the requests answered at once, or null when none is valid', () =>
  withHome(async (home) => {
    await installUnit(home);
    const most = SELLER_LIMIT_CEILINGS.maxConcurrentRequests;
    for (const [written, shown] of [
      [most, most],
      [most + 1, null],
      [undefined, null],
    ] as const) {
      await daemonReady(home, undefined, { maxConcurrentRequests: written });
      const result = await run(['seller', 'status', '--json'], {
        env: { GYBLOS_HOME: home.home },
        cwd: home.root,
        status: system(home),
      });
      assert.equal(payload(result.stdout).maxConcurrentRequests, shown);
    }
  }));

void test('seller status --json gives the cached input by model, none without a file, or null when unreadable', () =>
  withHome(async (home) => {
    await daemonReady(home);
    await installUnit(home);
    const total = {
      modelId: 'qwen3-0.6b',
      answers: 3,
      reported: 2,
      inputTokens: 200,
      cachedTokens: 40,
    };
    const day = Math.floor(NOW / 86_400_000);
    const file = join(home.seller, 'cached-input.json');
    for (const [written, shown] of [
      [undefined, []],
      [JSON.stringify({ version: 1, days: [{ day, ...total }] }), [total]],
      ['{', null],
    ] as const) {
      if (written !== undefined) await writeFile(file, written);
      const result = await run(['seller', 'status', '--json'], {
        env: { GYBLOS_HOME: home.home },
        cwd: home.root,
        status: system(home),
      });
      assert.deepEqual(payload(result.stdout).cachedInput, shown);
    }
  }));

void test('seller status --json reports a stopped seller as data and exits 1', () =>
  withHome(async (home) => {
    await installUnit(home);
    const stopped = system(home, {
      probe: async () => ({ code: 3, output: '' }),
    });
    const result = await run(['seller', 'status', '--json'], {
      env: { GYBLOS_HOME: home.home },
      cwd: home.root,
      status: stopped,
    });
    assert.equal(result.code, 1);
    assert.equal(document(result.stdout).ok, true);
    assert.equal(payload(result.stdout).result, 'STOPPED');
  }));

void test('seller status --json without a role is a failure document', () =>
  withHome(
    async (home) => {
      const result = await run(['seller', 'status', '--json'], {
        env: { GYBLOS_HOME: home.home },
        cwd: home.root,
        status: system(home),
      });
      assert.equal(result.code, 1);
      const resultDocument = document(result.stdout);
      assert.equal(resultDocument.ok, false);
      assert.equal(resultDocument.code, 'CLI_CONFIG_MISSING');
      assert.equal(
        (resultDocument.detail as Record<string, unknown>).code,
        'SELLER_ROLE_MISSING',
      );
    },
    { role: false },
  ));

void test('config validate previews effective margin prices without serializing upstream costs', async () => {
  await withFile(
    BASE +
      '[[offers]]\nmodel = "sale-demo"\ncustom = true\nreasoning = ["off"]\nengine = { kind = "openai", url = "https://example.com/v1", context_tokens = 4096, prompt_cache = true }\nprice = { input_per_mtok = "1", output_per_mtok = "1", currency = "USDC" }\ncost = { input_per_mtok = "2.127", output_per_mtok = "3.129", target_margin_bps = 5000 }\n',
    async (path) => {
      const result = await run(
        ['config', 'validate', '--config', path, '--json'],
        { env: {}, cwd: process.cwd() },
      );
      assert.equal(result.code, 0, result.stdout);
      assert.match(result.stdout, /4\.254/);
      assert.doesNotMatch(
        result.stdout,
        /2\.127|3\.129|targetMarginBps|"cost"/,
      );
    },
  );
});
