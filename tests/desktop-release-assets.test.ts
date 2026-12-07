import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

import { WINDOWS } from '@gyblos/runtime/private-mode';

import {
  fakeMacTools,
  syntheticDesktopPackaging,
} from './support/desktop-packaging';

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

void test(
  'macOS packaging writes the app as a .zip and as a disk image with an Applications shortcut, and the archive step reuses a signed disk image',
  { skip: process.platform !== 'darwin' },
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-mac-release-'));
    try {
      const fixture = await syntheticDesktopPackaging(root);
      const bin = join(root, 'bin');
      await fakeMacTools(bin, fixture.signingLog);
      const env = { PATH: `${bin}${delimiter}${process.env.PATH ?? ''}` };
      const release = join(root, 'dist/release');
      const signed = join(root, 'dist/packages/Gyblos-darwin-arm64.dmg');
      await mkdir(join(root, 'dist/packages'), { recursive: true });
      await writeFile(signed, 'stale-signed-image');
      await fixture.buildMac(env);
      await assert.rejects(readFile(signed), { code: 'ENOENT' });
      const names = [
        'gyblos-desktop-0.1.0-darwin-arm64.dmg',
        'gyblos-desktop-0.1.0-darwin-arm64.zip',
        'gyblos-desktop-darwin-arm64.dmg',
        'gyblos-desktop-darwin-arm64.zip',
      ];
      assert.deepEqual(
        (await readdir(release)).sort(),
        names.flatMap((name) => [name, `${name}.sha256`]).sort(),
      );
      const image = await readFile(
        join(release, 'gyblos-desktop-0.1.0-darwin-arm64.dmg'),
        'utf8',
      );
      assert.deepEqual(image.split('\n'), [
        '.',
        './Applications',
        './Gyblos.app',
        './Gyblos.app/Contents',
        './Gyblos.app/Contents/MacOS',
        './Gyblos.app/Contents/MacOS/gyblos-desktop',
        '/Applications',
        '',
      ]);
      await fixture.archiveOnlyMac(env);
      assert.equal(
        await readFile(
          join(release, 'gyblos-desktop-darwin-arm64.dmg'),
          'utf8',
        ),
        image,
      );
      await writeFile(signed, 'synthetic-signed-image');
      await fixture.archiveOnlyMac(env);
      for (const name of [
        'gyblos-desktop-0.1.0-darwin-arm64.dmg',
        'gyblos-desktop-darwin-arm64.dmg',
      ]) {
        const bytes = await readFile(join(release, name));
        assert.equal(bytes.toString(), 'synthetic-signed-image');
        assert.equal(
          await readFile(join(release, `${name}.sha256`), 'utf8'),
          `${createHash('sha256').update(bytes).digest('hex')}  ${name}\n`,
        );
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
