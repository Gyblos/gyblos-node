// Rebuilding the same release must not retain removed assets or an obsolete checksum.
// The packaging CLI runs with synthetic build assets and an unloaded fake native binding.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';

import {
  listTarball,
  syntheticDesktopPackaging,
} from './support/desktop-packaging';

void test('rebuilding a desktop archive replaces obsolete app assets and its checksum', async () => {
  const root = await mkdtemp(join(tmpdir(), 'gyb-desktop-archive-'));
  try {
    const fixture = await syntheticDesktopPackaging(root);
    const obsolete = join(fixture.renderer, 'obsolete.js');
    await writeFile(obsolete, 'synthetic obsolete asset');
    await fixture.build('linux-x64');
    assert.match(await listTarball(fixture.linuxArchive), /obsolete\.js/);
    await rm(obsolete);
    await writeFile(
      join(fixture.renderer, 'current.js'),
      'synthetic current asset',
    );
    await fixture.build('linux-x64');
    const entries = await listTarball(fixture.linuxArchive);
    assert.doesNotMatch(entries, /obsolete\.js/);
    assert.match(entries, /current\.js/);
    const digest = createHash('sha256')
      .update(await readFile(fixture.linuxArchive))
      .digest('hex');
    assert.equal(
      await readFile(`${fixture.linuxArchive}.sha256`, 'utf8'),
      `${digest}  ${basename(fixture.linuxArchive)}\n`,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
