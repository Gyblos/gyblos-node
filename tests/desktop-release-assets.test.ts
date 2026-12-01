import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { WINDOWS } from '@gyblos/runtime/private-mode';

import { syntheticDesktopPackaging } from './support/desktop-packaging';

void test(
  'packaging writes each release archive under its versioned and version-less names with a checksum naming each',
  { skip: WINDOWS },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-release-'));
    try {
      const fixture = await syntheticDesktopPackaging(root);
      await fixture.build();
      const release = join(root, 'dist/release');
      assert.deepEqual((await readdir(release)).sort(), [
        'gyblos-desktop-0.1.0-win32-x64.zip',
        'gyblos-desktop-0.1.0-win32-x64.zip.sha256',
        'gyblos-desktop-win32-x64.zip',
        'gyblos-desktop-win32-x64.zip.sha256',
      ]);
      const archive = await readFile(fixture.archive);
      assert.deepEqual(
        await readFile(join(release, 'gyblos-desktop-win32-x64.zip')),
        archive,
      );
      const digest = createHash('sha256').update(archive).digest('hex');
      for (const name of [
        'gyblos-desktop-0.1.0-win32-x64.zip',
        'gyblos-desktop-win32-x64.zip',
      ])
        assert.equal(
          await readFile(join(release, `${name}.sha256`), 'utf8'),
          `${digest}  ${name}\n`,
        );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
