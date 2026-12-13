import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { defaultUpdateSystem } from '@gyblos/node-app/cli-self-update';

import { withHome } from './support/self-update-fixture';

void test('the production update system uses the real legacy service detector', async (context) => {
  const uid = process.getuid?.();
  if (
    (process.platform !== 'linux' && process.platform !== 'darwin') ||
    uid === undefined ||
    uid === 0
  )
    return context.skip('a non-root Linux or macOS account is required');
  await withHome(async (home) => {
    const accountHome = join(home, 'account');
    const directory =
      process.platform === 'darwin'
        ? join(accountHome, 'Library/LaunchAgents')
        : join(accountHome, '.config/systemd/user');
    const file = join(
      directory,
      process.platform === 'darwin'
        ? 'com.gyblos.seller.plist'
        : 'gyblos-seller.service',
    );
    await mkdir(directory, { recursive: true });
    await writeFile(
      file,
      process.platform === 'darwin'
        ? '<string>apps/node/src/main.ts</string>\n'
        : 'ExecStart="/opt/node24/bin/node" --import tsx apps/node/src/main.ts\n',
    );
    const before = process.env.HOME;
    process.env.HOME = accountHome;
    try {
      const system = defaultUpdateSystem({});
      assert.equal(await system.serviceOutdated(), true);
      await writeFile(
        file,
        process.platform === 'darwin'
          ? '<string>gyblos</string>\n<string>seller</string>\n<string>start</string>\n'
          : 'ExecStart=/usr/bin/gyblos seller start\n',
      );
      assert.equal(await system.serviceOutdated(), false);
    } finally {
      if (before === undefined) delete process.env.HOME;
      else process.env.HOME = before;
    }
  });
});
