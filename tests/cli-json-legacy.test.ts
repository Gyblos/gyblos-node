import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { homeLayout, ROLE_FILES, rolePathIn } from '@gyblos/config/home';
import { main as channelsMain } from '@gyblos/node-app/buyer-channels-cli';
import { main as sellersMain } from '@gyblos/node-app/buyer-sellers-cli';
import { SELLER_PROMO_COMMANDS } from '@gyblos/node-app/constants';

import { promoCommand } from '../apps/node/src/cli-promo';
import {
  saveBuyerSettingsFile,
  writeBuyerConfig,
} from './support/buyer-config';
import { discoveryHome, discoveryRun } from './support/buyer-discovery';
import { detailOf, documentOf, payloadOf } from './support/cli-json-document';
import { sellerHome } from './support/seller-promo-home';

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

async function sellersWithDiscovery() {
  const home = await discoveryHome();
  const run = await discoveryRun();
  await writeBuyerConfig(
    join(homeLayout(home.environment).roles.buyer, 'config.toml'),
    run.config,
  );
  return { home, run };
}

void test('buyer sellers --json writes one success document with the listing', async (t) => {
  const { home, run } = await sellersWithDiscovery();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const text = capture();
  const code = await sellersMain(
    ['--json', '--model', run.config.request.selection.modelId],
    {
      environment: home.environment,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ sellers: [run.entry], next: null, generatedAt: 0 }),
          { status: 200 },
        ),
      now: run.context.now,
      out: text.deps.out,
      err: text.deps.err,
    },
  );
  assert.equal(code, 0);
  assert.deepEqual(text.err, []);
  assert.equal(documentOf(text.out.join('')).ok, true);
  const data = payloadOf(text.out.join(''));
  assert.equal(data.model, run.config.request.selection.modelId);
  assert.equal(data.degraded, false);
  const sellers = data.sellers as { nodeId: string; source: string }[];
  assert.equal(
    sellers.find((seller) => seller.source === 'index')?.nodeId,
    run.known.catalog.nodeId,
  );
});

void test('buyer sellers --json reports a degraded index read inside the document and keeps exit 0', async (t) => {
  const { home, run } = await sellersWithDiscovery();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const text = capture();
  const code = await sellersMain(['--json'], {
    environment: home.environment,
    fetchImpl: async () => {
      throw new Error('index down');
    },
    now: run.context.now,
    out: text.deps.out,
    err: text.deps.err,
  });
  assert.equal(code, 0);
  assert.equal(documentOf(text.out.join('')).ok, true);
  const data = payloadOf(text.out.join(''));
  assert.equal(data.degraded, true);
  assert.deepEqual(
    (data.sellers as { source: string }[]).map((seller) => seller.source),
    ['config'],
  );
});

void test('buyer sellers --json without a buyer config writes a failure document', async (t) => {
  const home = await discoveryHome();
  t.after(() => home.close());
  const text = capture();
  const code = await sellersMain(['--json'], {
    environment: home.environment,
    out: text.deps.out,
    err: text.deps.err,
  });
  assert.equal(code, 1);
  assert.deepEqual(text.err, []);
  const document = documentOf(text.out.join(''));
  assert.equal(document.ok, false);
  assert.equal(document.code, 'CLI_CONFIG_MISSING');
  assert.deepEqual(detailOf(text.out.join('')), {
    code: 'BUYER_SELLERS_CONFIG_MISSING',
  });
});

void test('buyer sellers --json with an unknown flag writes a usage document', async (t) => {
  const { home, run } = await sellersWithDiscovery();
  t.after(async () => {
    await run.wire.close();
    await home.close();
  });
  const text = capture();
  const code = await sellersMain(['--json', '--bogus'], {
    environment: home.environment,
    out: text.deps.out,
    err: text.deps.err,
  });
  assert.equal(code, 1);
  assert.deepEqual(text.err, []);
  assert.equal(documentOf(text.out.join('')).code, 'CLI_USAGE');
  assert.equal(detailOf(text.out.join('')).code, 'BUYER_SELLERS_USAGE');
});

void test('buyer channels --json writes the listing inside one success document', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyb-legacy-channels-json-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  await saveBuyerSettingsFile({ GYBLOS_HOME: home });
  const text = capture();
  const code = await channelsMain(['--json'], {
    ...text.deps,
    environment: { GYBLOS_HOME: home },
    now: () => 0,
  });
  assert.equal(code, 0);
  assert.deepEqual(text.err, []);
  assert.deepEqual(payloadOf(text.out.join('')), { channels: [] });
});

void test('buyer channels --json with unreadable channels writes a failure document', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-legacy-channels-bad-'));
  const file = join(root, 'not-a-home');
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(file, '');
  const text = capture();
  const code = await channelsMain(['--json'], {
    ...text.deps,
    environment: { GYBLOS_HOME: file },
    now: () => 0,
  });
  assert.equal(code, 1);
  assert.deepEqual(text.err, []);
  const document = documentOf(text.out.join(''));
  assert.equal(document.ok, false);
  assert.equal(document.code, 'CLI_PRIVATE_FILE_UNREADABLE');
  assert.equal(detailOf(text.out.join('')).code, 'CHANNEL_LIST_UNREADABLE');
});

void test('seller promo list --json writes the rows inside one success document', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST, '--json'], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    0,
  );
  assert.deepEqual(listed.err, []);
  assert.deepEqual(payloadOf(listed.out.join('')), []);
});

void test('seller promo list --json writes a usage failure document', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST, 'extra', '--json'], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    1,
  );
  assert.deepEqual(listed.err, []);
  assert.equal(documentOf(listed.out.join('')).code, 'CLI_USAGE');
  assert.equal(detailOf(listed.out.join('')).code, 'PROMO_BATCH_USAGE');
});

void test('seller promo list --json writes a failure document for a corrupt batch file', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  await writeFile(
    rolePathIn(fixture.environment, 'seller', ROLE_FILES.sellerPromoBatches),
    'not json\n',
    { mode: 0o600 },
  );
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST, '--json'], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    1,
  );
  assert.deepEqual(listed.err, []);
  assert.equal(
    documentOf(listed.out.join('')).code,
    'CLI_PRIVATE_FILE_UNREADABLE',
  );
  assert.equal(detailOf(listed.out.join('')).code, 'PROMO_BATCHES_UNAVAILABLE');
});

void test('seller promo list --json after -- is still a human usage error', async (t) => {
  const fixture = await sellerHome();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const listed = capture();
  assert.equal(
    await promoCommand([SELLER_PROMO_COMMANDS.LIST, '--', '--json'], {
      env: fixture.environment,
      stdout: listed.deps.out,
      stderr: listed.deps.err,
    }),
    1,
  );
  assert.deepEqual(listed.out, []);
  assert.match(listed.err.join(''), /Usage: gyblos seller promo/u);
});
