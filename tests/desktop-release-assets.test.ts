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

import {
  fakeMacTools,
  syntheticDesktopPackaging,
} from './support/desktop-packaging';

void test('packaging writes each release archive under its versioned and version-less names with a checksum naming each', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-release-'));
  try {
    const fixture = await syntheticDesktopPackaging(root);
    await fixture.build('linux-x64');
    const installed = join(
      root,
      'dist/deb/gyblos-desktop-0.1.0-linux-x64/opt/Gyblos',
    );
    for (const file of ['LICENSE', 'LICENSES.chromium.html'])
      assert.deepEqual(
        await readFile(join(installed, file)),
        await readFile(
          join(root, 'dist/packages/gyblos-desktop-linux-x64', file),
        ),
      );
    const release = join(root, 'dist/release');
    assert.deepEqual((await readdir(release)).sort(), [
      'gyblos-desktop-0.1.0-linux-x64.deb',
      'gyblos-desktop-0.1.0-linux-x64.deb.sha256',
      'gyblos-desktop-0.1.0-linux-x64.tar.gz',
      'gyblos-desktop-0.1.0-linux-x64.tar.gz.sha256',
      'gyblos-desktop-linux-x64.deb',
      'gyblos-desktop-linux-x64.deb.sha256',
      'gyblos-desktop-linux-x64.tar.gz',
      'gyblos-desktop-linux-x64.tar.gz.sha256',
    ]);
    for (const extension of ['tar.gz', 'deb']) {
      const versioned = `gyblos-desktop-0.1.0-linux-x64.${extension}`;
      const copy = `gyblos-desktop-linux-x64.${extension}`;
      const archive = await readFile(join(release, versioned));
      assert.deepEqual(await readFile(join(release, copy)), archive);
      const digest = createHash('sha256').update(archive).digest('hex');
      for (const name of [versioned, copy])
        assert.equal(
          await readFile(join(release, `${name}.sha256`), 'utf8'),
          `${digest}  ${name}\n`,
        );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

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
      await fixture.build('darwin-arm64', env);
      await assert.rejects(readFile(signed), { code: 'ENOENT' });
      const bundle = join(root, 'dist/packages/Gyblos-darwin-arm64');
      for (const file of ['LICENSE', 'LICENSES.chromium.html'])
        assert.deepEqual(
          await readFile(join(bundle, 'Gyblos.app/Contents/Resources', file)),
          await readFile(join(bundle, file)),
        );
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
        './Gyblos.app/Contents/Resources',
        './Gyblos.app/Contents/Resources/LICENSE',
        './Gyblos.app/Contents/Resources/LICENSES.chromium.html',
        '/Applications',
        '',
      ]);
      await fixture.archiveOnly('darwin-arm64', env);
      assert.equal(
        await readFile(
          join(release, 'gyblos-desktop-darwin-arm64.dmg'),
          'utf8',
        ),
        image,
      );
      await writeFile(signed, 'synthetic-signed-image');
      await fixture.archiveOnly('darwin-arm64', env);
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
