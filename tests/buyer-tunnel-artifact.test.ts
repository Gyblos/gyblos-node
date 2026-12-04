import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { prepareConnector } from '@gyblos/buyer/gateway-tunnel-artifact';
import { buyerTunnelLayout } from '@gyblos/config/home-gateway';
import { ensurePrivateDirectory } from '@gyblos/runtime/private-file';

void test('a connector download is verified before publication and a cached executable is reverified on every use', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-download-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const layout = buyerTunnelLayout({ GYBLOS_HOME: home });
  await ensurePrivateDirectory(layout.root);
  const bytes = 'synthetic pinned connector';
  const asset = {
    name: 'synthetic-connector',
    digest: createHash('sha256').update(bytes).digest('hex'),
  };
  const run = (body: string) =>
    prepareConnector(
      layout,
      new AbortController().signal,
      asset,
      async () => new Response(body),
    );
  await assert.rejects(run('wrong content'));
  await assert.rejects(readFile(layout.executable(asset.digest)), {
    code: 'ENOENT',
  });
  await run(bytes);
  assert.equal(await run('never fetched'), layout.executable(asset.digest));
  if (process.platform !== 'win32') {
    await chmod(layout.executable(asset.digest), 0o777);
    await assert.rejects(run(bytes));
    await chmod(layout.executable(asset.digest), 0o700);
  }
  await writeFile(layout.executable(asset.digest), 'modified');
  await assert.rejects(run(bytes));
});

void test('a new pin installs alongside the previous release', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'gyblos-tunnel-upgrade-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const layout = buyerTunnelLayout({ GYBLOS_HOME: home });
  await ensurePrivateDirectory(layout.root);
  const paths = [];
  for (const bytes of ['old release', 'new release']) {
    const asset = {
      name: 'stub',
      digest: createHash('sha256').update(bytes).digest('hex'),
    };
    paths.push(
      await prepareConnector(
        layout,
        new AbortController().signal,
        asset,
        async () => new Response(bytes),
      ),
    );
  }
  assert.notEqual(paths[0], paths[1]);
});
