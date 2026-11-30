// Release metadata is synthetic and bounded; no remote calls or executable downloads.
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkDesktopUpdate } from '@gyblos/desktop/update-check';

const current = '0.1.0-beta.11';
const cap = 262144;
const releases = 'https://api.github.com/repos/Gyblos/gyblos-node/releases';
const targets = [
  ['darwin', 'arm64', '.zip'],
  ['win32', 'x64', '.zip'],
  ['linux', 'x64', '.tar.gz'],
  ['linux', 'x64', '.deb'],
] as const;
const uploader = {
  login: 'github-actions[bot]',
  type: 'Bot',
  ...Object.fromEntries(
    ['html', 'followers', 'gists', 'repos', 'events', 'received_events'].map(
      (key) => [key + '_url', 'https://api.github.com/users/actions/' + key],
    ),
  ),
};
const asset = (name: string) => ({
  name,
  url: releases + '/assets/1',
  browser_download_url: releases + '/download/' + name,
  digest: 'sha256:' + '0'.repeat(64),
  uploader,
});
const files = (kinds: readonly string[]) =>
  targets.flatMap(([platform, arch, extension]) =>
    kinds.flatMap((kind) => {
      const name = 'gyblos-desktop-' + kind + platform + '-' + arch + extension;
      return [asset(name), asset(name + '.sha256')];
    }),
  );
const release = (tag = '0.1.0-beta.12', kinds = [tag + '-', '']) => ({
  tag_name: 'v' + tag,
  draft: false,
  prerelease: false,
  body: 'Release notes. '.repeat(1100),
  assets: [
    ...['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64']
      .map((target) => 'gyblos-' + tag + '-' + target + '.tar.gz')
      .concat('install.sh', 'install.ps1')
      .flatMap((name) =>
        [name, name + '.sha256', name + '.sigstore.json'].map(asset),
      ),
    ...files(kinds),
  ],
});
void test('desktop finds the newest release for its platform when the release list is larger than the size cap', async () => {
  const list = Array.from({ length: 10 }, (_, index) =>
    release('0.1.0-beta.' + String(15 - index)),
  );
  assert.ok(Buffer.byteLength(JSON.stringify(list)) > cap);
  const read = async (input: string | URL | Request) =>
    String(input) === releases + '?per_page=10'
      ? Response.json(list)
      : String(input) === releases + '/latest'
        ? Response.json(list[0])
        : new Response(null, { status: 404 });
  for (const [platform, arch] of targets)
    assert.deepEqual(
      await checkDesktopUpdate('0.1.0-beta.14', platform, arch, read),
      { current: '0.1.0-beta.14', available: '0.1.0-beta.15' },
    );
  for (const [version, platform, arch] of [
    ['0.1.0-beta.15', 'darwin', 'arm64'],
    ['0.1.0-beta.14', 'linux', 'arm64'],
  ] as const)
    assert.equal(
      (await checkDesktopUpdate(version, platform, arch, read)).available,
      null,
    );
});
void test('desktop reports newer beta with a matching desktop asset, without following a release URL', async () => {
  let reads = 0;
  const result = await checkDesktopUpdate(
    current,
    'darwin',
    'arm64',
    async (input, init) => {
      reads++;
      assert.equal(String(input), releases + '/latest');
      assert.equal(init?.redirect, 'error');
      assert.equal(init?.method, 'GET');
      assert.equal(new Headers(init?.headers).has('authorization'), false);
      return Response.json(release());
    },
  );
  assert.deepEqual(result, { current, available: '0.1.0-beta.12' });
  assert.equal(reads, 1);
});
void test('desktop ignores older, draft, incomplete and malformed releases but recognizes stable precedence', async () => {
  for (const record of [
    release(current),
    release('0.1.0-beta.9'),
    release('0.1.0-beta.01'),
    { ...release(), draft: true },
    { ...release(), assets: [] },
    release('0.1.0-beta.12', ['']),
    [release()],
  ]) {
    assert.equal(
      (
        await checkDesktopUpdate(current, 'darwin', 'arm64', async () =>
          Response.json(record),
        )
      ).available,
      null,
    );
  }
  assert.equal(
    (
      await checkDesktopUpdate(current, 'darwin', 'arm64', async () =>
        Response.json(release('0.1.0')),
      )
    ).available,
    '0.1.0',
  );
  assert.equal(
    (
      await checkDesktopUpdate('0.1.0', 'darwin', 'arm64', async () =>
        Response.json(release()),
      )
    ).available,
    null,
  );
});
void test('desktop update failures, oversized bodies and cancellation are silent and bounded', async () => {
  const aborted = AbortSignal.abort();
  let calls = 0;
  assert.equal(
    (
      await checkDesktopUpdate(
        current,
        'darwin',
        'arm64',
        async () => {
          calls++;
          return Response.json(release());
        },
        aborted,
      )
    ).available,
    null,
  );
  assert.equal(calls, 0);
  let cancelled = false;
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new Uint8Array(cap + 1));
    },
    cancel() {
      cancelled = true;
    },
  });
  assert.equal(
    (
      await checkDesktopUpdate(
        current,
        'darwin',
        'arm64',
        async () => new Response(stream),
      )
    ).available,
    null,
  );
  assert.equal(cancelled, true);
  assert.equal(
    (
      await checkDesktopUpdate(current, 'darwin', 'arm64', async () => {
        throw new Error('private');
      })
    ).available,
    null,
  );
});
