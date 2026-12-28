import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const NOTES_VERSION = '0.1.0-beta.20';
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

void test('both publishing stages check the release notes before producing artifacts', () => {
  const check = 'sh scripts/check-release-notes.sh "$version"';
  for (const path of [
    'scripts/release-image.sh',
    'scripts/publish-installer.sh',
  ]) {
    const script = read(path);
    assert.ok(script.includes(check), path);
    assert.ok(script.indexOf(check) < script.indexOf('mktemp -d'), path);
  }
});

void test('release notes accept their own version and reject a different tag', () => {
  const check = (version: string) =>
    spawnSync(
      'sh',
      [join(REPOSITORY_ROOT, 'scripts/check-release-notes.sh'), version],
      { encoding: 'utf8' },
    );
  const stale = check('0.1.0-beta.19');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Update the release notes for 0\.1\.0-beta\.19/);
  const current = check(NOTES_VERSION);
  assert.equal(current.status, 0, current.stderr);
});

void test('the current release notes cover the upgrade and known limits', () => {
  const publish = read('scripts/publish-installer.sh');
  const changes = publish.slice(
    publish.indexOf('## Changes'),
    publish.indexOf('## Desktop app'),
  );
  for (const expected of [
    `## Changes in ${NOTES_VERSION}`,
    'beta.19 buyers cannot',
    'GitHub',
    'gyblos buyer login',
    'ten minutes after the channel expires',
    'disable_thinking',
    'thinking = "chat_template"',
    'thinking = "enable_thinking"',
    'first text',
    'session',
    'balance',
    '/issues/1612',
    '/issues/1621',
  ])
    assert.ok(changes.includes(expected), expected);
  assert.doesNotMatch(changes, /less than one second old/);
});

void test('the beta.20 notes tell a seller what to change before updating and before going back', () => {
  const publish = read('scripts/publish-installer.sh');
  const sellers = publish.slice(
    publish.indexOf('### For sellers'),
    publish.indexOf('### Known limits'),
  );
  for (const expected of [
    'gyblos tokenizer --model <model>',
    'docker compose run --rm seller tokenizer --model <model>',
    'TOKENIZER_UNAVAILABLE',
    'deepseek-v4.1-flash-1214',
    'UNKNOWN_MODEL',
    'max_concurrent_requests',
  ])
    assert.ok(sellers.includes(expected), expected);
  const back = publish.slice(
    publish.indexOf('## Going back'),
    publish.indexOf('## Verify a download'),
  );
  assert.match(back, /Going back to beta\.19 is not supported/);
  for (const expected of [
    '128 questions',
    'recharge was tried',
    'many closed channels',
    'thinking',
    'max_concurrent_requests',
    'options',
    'deepseek-v4.1-flash-1214',
    'continue_budget_usdc',
  ])
    assert.ok(back.includes(expected), expected);
});
