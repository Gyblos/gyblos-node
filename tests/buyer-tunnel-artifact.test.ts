import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buyerTunnelLayout } from '@gyblos/config/home-gateway';
import { prepareConnector } from '@gyblos/node-app/buyer-tunnel-artifact';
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
  await assert.rejects(readFile(layout.executable), { code: 'ENOENT' });
  await run(bytes);
  assert.equal(await run('never fetched'), layout.executable);
  if (process.platform !== 'win32') {
    await chmod(layout.executable, 0o777);
    await assert.rejects(run(bytes));
    await chmod(layout.executable, 0o700);
  }
  await writeFile(layout.executable, 'modified');
  await assert.rejects(run(bytes));
});
