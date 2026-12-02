import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { removeDesktopActivityArtifacts } from '@gyblos/desktop/migrations';

void test('obsolete desktop activity artifacts are removed without touching other files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-activity-cleanup-'));
  try {
    const artifacts = [
      'desktop-activity-v1.json',
      'desktop-activity-v1.lock',
      'desktop-activity-v1.lock.takeover',
      'desktop-activity-v1.json.12345678-1234-1234-1234-123456789abc.tmp',
      'desktop-activity-v1.lock.12345678-1234-1234-1234-123456789abc.stale',
    ];
    const kept = [
      'paypal-sandbox-v1.json',
      'paypal-sandbox-v1.lock',
      'desktop-activity-v1.json.bak',
      'desktop-activity-v1.json.deadbeef01.tmp',
      'desktop-activity-v1.json.12345678-1234-1234-1234-123456789abc.stale',
      'desktop-activity-v1.json.manual.tmp',
      'desktop-activity-v1.lock.12345678-1234-1234-1234-123456789abc.tmp',
      'desktop-activity-v1.lock.operator.stale',
      'desktop-activity-v1.lock.manual.stale',
      'desktop-activity-v2.json',
      'notes.txt',
    ];
    for (const name of [...artifacts, ...kept])
      await writeFile(join(directory, name), `synthetic ${name}`);
    await removeDesktopActivityArtifacts(directory);
    for (const name of artifacts)
      await assert.rejects(readFile(join(directory, name), 'utf8'));
    for (const name of kept)
      assert.equal(
        await readFile(join(directory, name), 'utf8'),
        `synthetic ${name}`,
      );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

void test('activity cleanup ignores missing and non-absolute directories', async () => {
  await removeDesktopActivityArtifacts(undefined);
  await removeDesktopActivityArtifacts('relative/path');
  await removeDesktopActivityArtifacts(
    join(tmpdir(), 'gyblos-activity-cleanup-missing', 'does-not-exist'),
  );
});

void test('startup registers buyer services before awaiting artifact cleanup', async () => {
  const source = await readFile('apps/desktop/src/main.ts', 'utf8');
  const x402 = source.indexOf('registerDesktopX402(');
  const node = source.indexOf('registerDesktopNode(');
  const cleanup = source.indexOf('removeDesktopActivityArtifacts(');
  assert.ok(x402 > -1 && node > -1 && cleanup > -1);
  assert.ok(x402 < cleanup);
  assert.ok(node < cleanup);
});
