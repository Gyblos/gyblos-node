import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { desktopRemoteAccessPaths } from '@gyblos/config/home-desktop';
import { REMOTE_ACCESS } from '@gyblos/desktop/remote-access-model';
import { remoteAccessStore } from '@gyblos/desktop/remote-access-storage';

void test('remote access storage persists the URL and credential as one private pair', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'gyblos-remote-access-'));
  try {
    const store = remoteAccessStore(profile);
    const pair = {
      publicUrl: 'https://gateway.example.com',
      token: 'synthetic-token-canary',
    };
    assert.equal(await store.read(), undefined);
    await store.write(pair);
    assert.deepEqual(await store.read(), pair);
    const raw: unknown = JSON.parse(
      await readFile(desktopRemoteAccessPaths(profile).state, 'utf8'),
    );
    assert.deepEqual(raw, { version: 1, ...pair });
    const bounded = {
      publicUrl: pair.publicUrl,
      token: 'x'.repeat(REMOTE_ACCESS.MAX_TOKEN),
    };
    await store.write(bounded);
    assert.deepEqual(await store.read(), bounded);

    await writeFile(
      desktopRemoteAccessPaths(profile).state,
      JSON.stringify({ version: 1, publicUrl: pair.publicUrl }),
    );
    await assert.rejects(store.read(), /Invalid remote access configuration/);
    await writeFile(
      desktopRemoteAccessPaths(profile).state,
      JSON.stringify({ version: 1, token: pair.token }),
    );
    await assert.rejects(store.read(), /Invalid remote access configuration/);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
