import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { REPOSITORY_ROOT } from './support/node-config-fixtures';

const NOTES_VERSION = '0.1.0-beta.22';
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

void test('the going-back notes only say not to go back', () => {
  const publish = read('scripts/publish-installer.sh');
  const back = publish.slice(
    publish.indexOf('## Going back'),
    publish.indexOf('## Verify a download'),
  );
  assert.equal(
    back.trim(),
    [
      '## Going back',
      '',
      'Do not go back to an earlier version of the app after updating to beta.20.',
      'Do not go back to beta.19 after updating.',
    ].join('\n'),
  );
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
  const stale = check('0.1.0-beta.21');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /Update the release notes for 0\.1\.0-beta\.21/);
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

void test('the beta.20 notes tell people what to prepare before updating', () => {
  const publish = read('scripts/publish-installer.sh');
  const buyers = publish.slice(
    publish.indexOf('### For buyers'),
    publish.indexOf('### For sellers'),
  );
  const sellers = publish.slice(
    publish.indexOf('### For sellers'),
    publish.indexOf('\n## Known limits'),
  );
  for (const expected of [
    'gyblos tokenizer --model <model>',
    'qwen3.6-35b-a3b',
    'qwen4-35b-a3b',
    'deepseek-v4.1-flash-1214',
  ]) {
    assert.ok(buyers.includes(expected), expected);
    assert.ok(sellers.includes(expected), expected);
  }
  for (const expected of [
    'docker compose run --rm seller tokenizer --model <model>',
    'TOKENIZER_UNAVAILABLE',
    'UNKNOWN_MODEL',
    'max_concurrent_requests',
    'After you update, stay online so that existing channels can settle.',
  ])
    assert.ok(sellers.includes(expected), expected);
});

void test('the beta.21 notes ask nothing of a beta.20 node and keep the beta.20 steps for older ones', () => {
  const publish = read('scripts/publish-installer.sh');
  const older = publish.indexOf('## Coming from beta.19 or earlier');
  const current = publish.slice(publish.indexOf('## Changes'), older);
  for (const expected of [
    'beta.20 needs no configuration change',
    'ENGINE_INVALID_RESPONSE',
    'cgroup v2',
    '**API keys**',
    '1 USDC',
    '**Total USDC**',
    '**Billing → Channels**',
    'you are not using, waits for its refund',
    'reads fail',
    'idle channels',
    '/en/buyers/opencode',
    'max_concurrent_requests',
    'cached_input_per_mtok',
    '[offers.promotions]',
    'up to 16 in total',
    '/en/sellers/operate#go-back-to-beta-20',
    '/en/buyers/command-line#install',
    'beta.20 refuses',
  ])
    assert.ok(current.includes(expected), expected);
  assert.doesNotMatch(current, /disable_thinking|tokenizer|sign in/);
  assert.ok(older < publish.indexOf('### For buyers'));
});

void test('the beta.22 notes say what key hiding misses and that beta.21 needs no preparation', () => {
  const publish = read('scripts/publish-installer.sh');
  const older = publish.indexOf('## Coming from beta.20 or earlier');
  const current = publish.slice(publish.indexOf('## Changes'), older);
  for (const expected of [
    'beta.21 needs no configuration change',
    'does not recognize every key',
    'hidden-values.txt',
    '/en/reference/data-and-privacy',
    '/en/buyers/openclaw',
    '/en/buyers/hermes',
    'gyblos seller service stop',
    'gyblos seller service start',
  ])
    assert.ok(current.includes(expected), expected);
  assert.ok(older < publish.indexOf('beta.20 needs no configuration change'));
});
