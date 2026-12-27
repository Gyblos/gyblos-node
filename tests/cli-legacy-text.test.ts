import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { homeLayout, ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { main as channelsMain } from '@gyblos/node-app/buyer-channels-cli';
import { chatSession } from '@gyblos/node-app/buyer-chat-cli';
import { main as sellersMain } from '@gyblos/node-app/buyer-sellers-cli';
import { runCli } from '@gyblos/node-app/cli';
import { SELLER_PROMO_COMMANDS } from '@gyblos/node-app/constants';
import {
  DIAGNOSTIC_CAUSES,
  DIAGNOSTIC_FORMAT,
  DIAGNOSTIC_LEVELS,
  DIAGNOSTIC_OUTCOMES,
} from '@gyblos/runtime/constants';
import { createDiagnosticLog } from '@gyblos/runtime/diagnostics';

import { promoCommand } from '../apps/node/src/cli-promo';
import {
  saveBuyerSettingsFile,
  writeBuyerConfig,
} from './support/buyer-config';
import { discoveryHome, discoveryRun } from './support/buyer-discovery';
import { sellerHome } from './support/seller-promo-home';

const noRequest: typeof fetch = async () => assert.fail('no request expected');

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    deps: {
      out: (text: string) => out.push(text),
      err: (text: string) => err.push(text),
    },
  };
}

async function sellersHome() {
  const home = await discoveryHome();
  const run = await discoveryRun();
  const { discovery: _discovery, ...config } = run.config;
  await writeBuyerConfig(
    join(homeLayout(home.environment).roles.buyer, 'config.toml'),
    config,
  );
  return { home, run };
}

void test('characterization: buyer sellers text listing is unchanged', async (t) => {
  const { home, run } = await sellersHome();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const text = capture();
  const code = await sellersMain([], {
    environment: home.environment,
    out: text.deps.out,
    err: text.deps.err,
  });
  assert.equal(code, undefined);
  assert.deepEqual(text.err, []);
  assert.equal(
    text.out.join(''),
    `nodeId    owner     state  source  pinned  model  in USDC/Mtok  out USDC/Mtok  price
${run.known.catalog.nodeId.slice(0, 8)}  ${run.known.catalog.owner.slice(0, 8)}  configured  config  -  -  -  -  -
`,
  );
});

void test('characterization: buyer channels text listing is unchanged', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-legacy-channels-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await saveBuyerSettingsFile({ GYBLOS_HOME: home });
  const text = capture();
  const code = await channelsMain([], {
    ...text.deps,
    environment: { GYBLOS_HOME: home },
    now: () => 0,
  });
  assert.equal(code, undefined);
  assert.equal(text.out.join(''), 'No payment channels.\n');
  assert.deepEqual(text.err, []);
});

void test('characterization: buyer chat text turn is unchanged', async () => {
  const output: string[] = [];
  const exit = await chatSession({
    model: 'synthetic',
    maxTokens: 8,
    maxAtomic: '0',
    request: noRequest,
    read: (() => {
      const answers = ['hello', '/exit'];
      return async () => answers.shift();
    })(),
    write: (text) => output.push(text),
    turn: async () => ({
      status: 'complete' as const,
      text: 'answer',
      usage: { input: 3, output: 4 },
    }),
  });
  assert.equal(exit, undefined);
  assert.equal(
    output.join(''),
    'Model: synthetic\nMode: free\nType /new for a new conversation; /exit to quit. History stays in memory only.\n\nTokens: 3 input, 4 output\n',
  );
});

void test('characterization: logs text record is unchanged', async (t) => {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), 'gyb-legacy-logs-'),
  );
  const environment = { GYBLOS_HOME: root };
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = createDiagnosticLog(
    rolePathIn(environment, 'buyer', ROLE_FILES.diagnostics),
  );
  log.write({
    schema: DIAGNOSTIC_FORMAT.schema,
    id: '11111111-1111-4111-8111-111111111111',
    at: '1970-01-01T00:00:01.000Z',
    version: DIAGNOSTIC_FORMAT.sourceVersion,
    level: DIAGNOSTIC_LEVELS.ERROR,
    component: 'synthetic',
    operation: 'request',
    phase: 'execute',
    correlationId: '22222222-2222-4222-8222-222222222222',
    code: 'FAILED',
    outcome: DIAGNOSTIC_OUTCOMES.FAILURE,
    cause: DIAGNOSTIC_CAUSES.UNKNOWN,
    durationMs: 7,
  });
  await log.close();
  let stdout = '';
  const stderr: string[] = [];
  const code = await runCli(['logs', '--role', 'buyer', '--limit', '10'], {
    env: environment,
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => stderr.push(text),
  });
  assert.equal(code, 0);
  assert.deepEqual(stderr, []);
  assert.equal(
    stdout,
    '1970-01-01T00:00:01.000Z error synthetic/request execute FAILED failure cause=unknown durationMs=7 correlation=22222222-2222-4222-8222-222222222222 version=source\n',
  );
});

void test('characterization: seller promo list text rows are unchanged', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const empty = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST], {
      env: fixture.environment,
      stdout: empty.deps.out,
      stderr: empty.deps.err,
    }),
    0,
  );
  assert.equal(empty.out.join(''), 'No promo codes minted.\n');
  await writeFile(
    rolePathIn(fixture.environment, 'seller', ROLE_FILES.sellerPromoBatches),
    `${JSON.stringify({
      version: 1,
      batches: [
        {
          id: '0011223344556677',
          owner: fixture.owner,
          createdAt: 1000,
          expiresAt: 86_401_000,
          discountBps: 5000,
          nonces: ['aa'.repeat(16), 'bb'.repeat(16)],
        },
      ],
    })}\n`,
    { mode: 0o600 },
  );
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    0,
  );
  assert.equal(
    listed.out.join(''),
    '0011223344556677  50% off  minted 1970-01-01T00:00:01.000Z  expires 1970-01-02T00:00:01.000Z  0/2 redeemed\n',
  );
});
