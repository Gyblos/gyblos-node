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

void test('the beta.19 notes state the buyer, RPC and offer changes that users see', () => {
  const publish = read('scripts/publish-installer.sh');
  const notes = publish.slice(
    publish.indexOf('cat >"$out/notes.md" <<EOF'),
    publish.indexOf('\nEOF\n'),
  );
  const changes = notes.slice(
    notes.indexOf('## Changes\n'),
    notes.indexOf('## Desktop app'),
  );
  assert.ok(changes.length > 0, 'changes section');
  assert.match(
    changes,
    /23 h 50 min by default/,
    'new default channel lifetime',
  );
  assert.match(
    changes,
    /When the desktop app loads its buyer settings/,
    'where the 1 h move runs',
  );
  assert.match(
    changes,
    /exactly 1 h/,
    'desktop migration of the old 1 h value',
  );
  assert.match(
    changes,
    /CLI configs keep their value/,
    'CLI configs are not migrated',
  );
  assert.match(
    changes,
    /last verified balance/,
    'desktop keeps the last verified balance',
  );
  assert.match(changes, /unavailable balance/, 'balance retry wording');
  assert.doesNotMatch(changes, /read time/, 'no read time is shown in the app');
  assert.match(changes, /less than one second old/, 'status read reuse window');
  assert.match(
    changes,
    /fewer chain reads/,
    'warm paid requests make fewer chain reads',
  );
  assert.match(changes, /must use https/, 'remote RPC URLs use https');
  assert.match(changes, /localhost, 127\.0\.0\.1 or \[::1\]/, 'loopback hosts');
  assert.doesNotMatch(changes, /--rpc-url/, 'the CLI has no --rpc-url flag');
  assert.match(
    changes,
    /more than twice Gyblos's own estimate/,
    'overbilled declared offer',
  );
  assert.match(
    changes,
    /until the buyer restarts/,
    'the stop lasts until a restart',
  );
});

void test('the beta.19 notes say a pinned seller is asked without waiting for the others, and a slow model does not hold up the catalog', () => {
  const publish = read('scripts/publish-installer.sh');
  const notes = publish.slice(
    publish.indexOf('cat >"$out/notes.md" <<EOF'),
    publish.indexOf('\nEOF\n'),
  );
  const changes = notes.slice(
    notes.indexOf('## Changes\n'),
    notes.indexOf('## Desktop app'),
  );
  for (const bullet of [
    '- Buyers: with a seller pinned (\\`pinned_node_id\\` or \\`--seller\\`), a request asks that seller for its quote without waiting for the other sellers to reply first.',
    '- Buyers: the model catalog loads faster. A slow model no longer holds up the reads of the models listed after it.',
  ])
    assert.ok(changes.includes(bullet), bullet);
});

void test('the beta.19 notes say a buyer process waits for its own held payment journal, and buyer chat --timing prints step times', () => {
  const publish = read('scripts/publish-installer.sh');
  const notes = publish.slice(
    publish.indexOf('cat >"$out/notes.md" <<EOF'),
    publish.indexOf('\nEOF\n'),
  );
  const changes = notes.slice(
    notes.indexOf('## Changes\n'),
    notes.indexOf('## Desktop app'),
  );
  for (const bullet of [
    '- Buyers: when this buyer process is still holding its own payment journal, a channel check waits up to 2 seconds for it, instead of failing at once.',
    '- Buyers: \\`gyblos buyer chat --timing\\` prints a \\`Timing:\\` line after each answer, showing how long each step took. Without the flag, each answer prints as before.',
  ])
    assert.ok(changes.includes(bullet), bullet);
});

void test('release notes explain buyer-first upgrades, login, migration and automatic close costs', () => {
  const publish = read('scripts/publish-installer.sh');
  const changes = publish.slice(
    publish.indexOf('## Changes\n'),
    publish.indexOf('## Desktop app'),
  );
  for (const expected of [
    'buyers before sellers',
    'beta.19 buyers cannot',
    'vLLM',
    'GitHub',
    'buyer login',
    'disable_thinking',
    'ten minutes',
    'SOL',
    'grace period',
    'Check status',
    'free models',
  ])
    assert.ok(changes.includes(expected), expected);
});
