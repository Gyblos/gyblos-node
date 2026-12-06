import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const read = (path: string) =>
  readFileSync(join(REPOSITORY_ROOT, path), 'utf8');

void test('a release is titled for the product and its notes cover the desktop app, the seller and verification', () => {
  const publish = read('scripts/publish-installer.sh');
  assert.ok(publish.includes('--title "Gyblos $version"'));
  const notes = publish.slice(
    publish.indexOf('cat >"$out/notes.md" <<EOF'),
    publish.indexOf('\nEOF\n'),
  );
  for (const heading of [
    '## Desktop app',
    '## Seller node',
    '## Verify a download',
  ])
    assert.ok(notes.includes(heading), heading);
  for (const target of ['darwin-arm64.zip', 'win32-x64.zip', 'linux-x64.deb'])
    assert.ok(notes.includes(`gyblos-desktop-$version-${target}`), target);
  assert.match(notes, /cosign verify-blob/);
  assert.match(notes, /Get-AuthenticodeSignature/);
  assert.match(notes, /spctl --assess/);
});
