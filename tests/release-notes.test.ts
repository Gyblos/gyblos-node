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
  for (const target of ['darwin-arm64.dmg', 'linux-x64.deb'])
    assert.ok(notes.includes(`gyblos-desktop-$version-${target}`), target);
  assert.match(notes, /cosign verify-blob/);
  assert.match(notes, /spctl --assess/);
});

void test('the beta.19 notes keep a beta.18 Windows home, state the wallet and CLI facts, and link each reference', () => {
  const publish = read('scripts/publish-installer.sh');
  const notes = publish.slice(
    publish.indexOf('cat >"$out/notes.md" <<EOF'),
    publish.indexOf('\nEOF\n'),
  );
  assert.match(
    notes,
    /custom \\`GYBLOS_HOME\\`/,
    'Windows seller migration keeps a custom GYBLOS_HOME',
  );
  assert.match(notes, /later releases do not attach/, 'retry reason');
  assert.match(
    notes,
    /foreground \\`gyblos seller start\\` does not read/,
    'foreground start does not read seller.env, so API keys must be exported',
  );
  assert.match(
    notes,
    /does not see the desktop app's wallet/,
    'desktop wallet is separate',
  );
  assert.match(notes, /beta\.18 defaulted to devnet/, 'mainnet default change');
  assert.match(
    notes,
    /does not settle/,
    'channels close needs --yes only when the seller does not settle',
  );
  assert.match(
    notes,
    /\[buyer command line page\]\(https:\/\/docs\.gyblos\.com\/en\/buyers\/command-line\)/,
    'buyer commands link their own page',
  );
});

void test('the going-back notes name the beta.19 keys that beta.18 and older releases refuse', () => {
  const publish = read('scripts/publish-installer.sh');
  const notes = publish.slice(
    publish.indexOf('cat >"$out/notes.md" <<EOF'),
    publish.indexOf('\nEOF\n'),
  );
  const back = notes.slice(
    notes.indexOf('## Going back'),
    notes.indexOf('## Verify a download'),
  );
  assert.ok(back.length > 0, 'going back section');
  assert.match(
    back,
    /disable_thinking/,
    'beta.18 sellers refuse disable_thinking',
  );
  assert.match(
    back,
    /confirmed_listings/,
    'beta.18 buyers refuse confirmed_listings',
  );
  assert.match(back, /catalog_models/, 'beta.18 buyers refuse catalog_models');
});
