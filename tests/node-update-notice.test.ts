// Owns the update notice of `gyblos seller status`: a released image (GYBLOS_VERSION) asks GitHub for the
// latest release and names a newer one with the command to update; a development build, the opt-out, an
// older or equal release, an unreachable or odd answer show nothing. Also covers version precedence.
// Offline; GitHub is faked.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

import { RUN_MODES } from '@gyblos/config';
import {
  newerVersion,
  UPDATE,
  updateNotice,
} from '@gyblos/node-app/cli-update';

import {
  daemonReady,
  installUnit,
  status,
  system,
  withHome,
} from './support/status-fixture';

void test('newerVersion follows semantic-version precedence', () => {
  for (const [candidate, current] of [
    ['0.1.0-beta.6', '0.1.0-beta.5'],
    ['0.1.0-beta.10', '0.1.0-beta.9'],
    ['0.1.0', '0.1.0-beta.9'],
    ['0.2.0-alpha', '0.1.9'],
    ['1.0.0', '0.99.99'],
    ['0.1.0-beta.1.1', '0.1.0-beta.1'],
    ['0.1.0-rc', '0.1.0-beta'],
  ] as const)
    assert.equal(
      newerVersion(candidate, current),
      true,
      `${candidate} > ${current}`,
    );
  for (const [candidate, current] of [
    ['0.1.0-beta.5', '0.1.0-beta.5'],
    ['0.1.0-beta.4', '0.1.0-beta.5'],
    ['0.1.0-beta.9', '0.1.0'],
    ['0.1.0-beta', '0.1.0-beta.1'],
    ['v0.1.0', '0.0.1'],
    ['0.1', '0.0.1'],
    ['01.0.0', '0.0.1'],
  ] as const)
    assert.equal(
      newerVersion(candidate, current),
      false,
      `${candidate} !> ${current}`,
    );
});

const latest = (body: unknown, statusCode = 200) => {
  const requests: { url: string; init: RequestInit }[] = [];
  return {
    requests,
    fetch: async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify(body), { status: statusCode });
    },
  };
};

const repository = 'https://github.com/Gyblos/gyblos-node';
const releases = 'https://api.github.com/repos/Gyblos/gyblos-node/releases';
const bot = 'https://api.github.com/users/github-actions%5Bbot%5D';
const uploader = {
  login: 'github-actions[bot]',
  id: 41898282,
  node_id: 'MDM6Qm90NDE4OTgyODI=',
  avatar_url: 'https://avatars.githubusercontent.com/in/15368?v=4',
  gravatar_id: '',
  url: bot,
  html_url: 'https://github.com/apps/github-actions',
  ...Object.fromEntries(
    [
      'followers',
      'following',
      'gists',
      'starred',
      'subscriptions',
      'organizations',
      'repos',
      'events',
      'received_events',
    ].map((key) => [`${key}_url`, `${bot}/${key}{/item}`]),
  ),
  type: 'Bot',
  user_view_type: 'public',
  site_admin: false,
};
const githubRelease = (version: string) => {
  const seller = [
    ...['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64'].map(
      (target) => `gyblos-${version}-${target}.tar.gz`,
    ),
    'install.sh',
    'install.ps1',
  ].flatMap((name) => [name, `${name}.sha256`, `${name}.sigstore.json`]);
  const desktop = [
    'darwin-arm64.zip',
    'linux-x64.deb',
    'linux-x64.tar.gz',
    'win32-x64.zip',
  ]
    .flatMap((file) => [
      `gyblos-desktop-${version}-${file}`,
      `gyblos-desktop-${file}`,
    ])
    .flatMap((name) => [name, `${name}.sha256`]);
  return {
    url: `${releases}/266251066`,
    assets_url: `${releases}/266251066/assets`,
    html_url: `${repository}/releases/tag/v${version}`,
    id: 266251066,
    author: uploader,
    node_id: 'RE_kwDOVN-Hbc4P3lI6',
    tag_name: `v${version}`,
    target_commitish: 'main',
    name: `v${version}`,
    draft: false,
    prerelease: false,
    created_at: '2026-11-29T23:01:12Z',
    published_at: '2026-11-29T23:13:41Z',
    assets: [...seller, ...desktop].map((name, index) => ({
      url: `${releases}/assets/${810251066 + index}`,
      id: 810251066 + index,
      node_id: 'RA_kwDOVN-Hbc4wS3M6',
      name,
      label: '',
      uploader,
      content_type: 'application/octet-stream',
      state: 'uploaded',
      size: 45496812,
      digest: `sha256:${'0'.repeat(64)}`,
      download_count: 1,
      created_at: '2026-11-29T23:13:41Z',
      updated_at: '2026-11-29T23:13:43Z',
      browser_download_url: `${repository}/releases/download/v${version}/${name}`,
    })),
    tarball_url: `${releases.replace('/releases', '/tarball')}/v${version}`,
    zipball_url: `${releases.replace('/releases', '/zipball')}/v${version}`,
    body: 'Release notes. '.repeat(1100),
  };
};
const sized = (bytes: number, unit = 'x') => {
  const empty = { tag_name: 'v0.1.0-beta.9', padding: '' };
  const room = bytes - Buffer.byteLength(JSON.stringify(empty));
  return {
    ...empty,
    padding: unit.repeat(Math.floor(room / Buffer.byteLength(unit))),
  };
};

void test('updateNotice reads a latest release the size of a real one, for image and packaged sellers on each platform', async () => {
  const release = githubRelease('0.1.0-beta.14');
  assert.ok(Buffer.byteLength(JSON.stringify(release)) > 65_536);
  for (const [mode, platform, how] of [
    [RUN_MODES.CONTAINER, 'linux', /`sh install\.sh update`/],
    [RUN_MODES.PACKAGED, 'linux', /`gyblos seller update`/],
    [RUN_MODES.PACKAGED, 'darwin', /`gyblos seller update`/],
    [RUN_MODES.PACKAGED, 'win32', /npm install -g gyblos@latest/],
  ] as const) {
    const notice =
      (await updateNotice(
        { GYBLOS_VERSION: '0.1.0-beta.13' },
        latest(release).fetch,
        mode,
        platform,
      )) ?? '';
    assert.match(
      notice,
      /^v0\.1\.0-beta\.14 is available \(this seller runs v0\.1\.0-beta\.13\); /,
      `${mode} ${platform}`,
    );
    assert.match(notice, how, `${mode} ${platform}`);
  }
});

void test('updateNotice counts the size cap in bytes, not characters', async () => {
  const older = { GYBLOS_VERSION: '0.1.0-beta.5' };
  const wide = sized(UPDATE.maxBytes + 3, '€');
  assert.ok(JSON.stringify(wide).length < UPDATE.maxBytes);
  assert.ok(Buffer.byteLength(JSON.stringify(wide)) > UPDATE.maxBytes);
  assert.equal(
    Buffer.byteLength(JSON.stringify(sized(UPDATE.maxBytes))),
    UPDATE.maxBytes,
  );
  assert.match(
    (await updateNotice(
      older,
      latest(sized(UPDATE.maxBytes)).fetch,
      RUN_MODES.CONTAINER,
    )) ?? '',
    /^v0\.1\.0-beta\.9 is available/,
  );
  for (const body of [sized(UPDATE.maxBytes + 1), wide])
    assert.equal(
      await updateNotice(older, latest(body).fetch, RUN_MODES.CONTAINER),
      undefined,
    );
});

void test('updateNotice reads a body with a byte order mark and ignores an empty, missing or malformed one', async () => {
  const older = { GYBLOS_VERSION: '0.1.0-beta.5' };
  const answer = (body: string | null) => async () => new Response(body);
  assert.match(
    (await updateNotice(
      older,
      answer(`\uFEFF${JSON.stringify({ tag_name: 'v0.1.0-beta.9' })}`),
      RUN_MODES.CONTAINER,
    )) ?? '',
    /^v0\.1\.0-beta\.9 is available/,
  );
  for (const body of [null, '', 'not json'])
    assert.equal(
      await updateNotice(older, answer(body), RUN_MODES.CONTAINER),
      undefined,
      String(body),
    );
});

void test('updateNotice stops reading past the size cap and cancels the rest of the body, even when cancelling fails', async () => {
  const chunk = new TextEncoder().encode(' '.repeat(16_384));
  for (const failing of [false, true]) {
    let pulled = 0;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"tag_name":"v9.0.0"}'));
      },
      pull(controller) {
        if (pulled >= 4_194_304) return controller.close();
        pulled += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
        if (failing) throw new Error('cancel failed');
      },
    });
    assert.equal(
      await updateNotice(
        { GYBLOS_VERSION: '0.1.0-beta.5' },
        async () => new Response(body),
        RUN_MODES.CONTAINER,
      ),
      undefined,
      String(failing),
    );
    assert.ok(pulled <= UPDATE.maxBytes + 2 * chunk.byteLength, String(pulled));
    assert.equal(cancelled, true);
  }
});

void test(
  'updateNotice reads a real-size release over a connection and ends a stalled one at its deadline',
  { timeout: 30_000 },
  async () => {
    const server = createServer((request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      if (request.url === '/stall') response.write('{"tag_name":');
      else response.end(JSON.stringify(githubRelease('0.1.0-beta.14')));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', () => resolve()),
    );
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const via = (path: string) => (_url: string, init: RequestInit) =>
      fetch(`http://127.0.0.1:${address.port}${path}`, init);
    try {
      assert.match(
        (await updateNotice(
          { GYBLOS_VERSION: '0.1.0-beta.13' },
          via('/release'),
          RUN_MODES.PACKAGED,
        )) ?? '',
        /^v0\.1\.0-beta\.14 is available/,
      );
      const started = performance.now();
      assert.equal(
        await updateNotice(
          { GYBLOS_VERSION: '0.1.0-beta.13' },
          via('/stall'),
          RUN_MODES.PACKAGED,
        ),
        undefined,
      );
      assert.ok(performance.now() - started >= UPDATE.timeoutMs - 100);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);

void test('updateNotice names a newer release only for a released image that checks', async () => {
  const newer = latest({ tag_name: 'v0.1.0-beta.6' });
  assert.equal(
    await updateNotice(
      { GYBLOS_VERSION: '0.1.0-beta.5' },
      newer.fetch,
      RUN_MODES.CONTAINER,
    ),
    'v0.1.0-beta.6 is available (this seller runs v0.1.0-beta.5); run `sh install.sh update` where you installed the seller, with the same `GYBLOS_DIR` if you installed with one.',
  );
  assert.match(
    (await updateNotice(
      { GYBLOS_VERSION: '0.1.0-beta.5' },
      latest({ tag_name: 'v0.1.0-beta.6' }).fetch,
      RUN_MODES.PACKAGED,
      'linux',
    )) ?? '',
    /; run `gyblos seller update`\.$/,
  );
  assert.match(
    (await updateNotice(
      { GYBLOS_VERSION: '0.1.0-beta.5' },
      latest({ tag_name: 'v0.1.0-beta.6' }).fetch,
      RUN_MODES.PACKAGED,
      'win32',
    )) ?? '',
    /; stop any running gyblos, run `npm install -g gyblos@latest`, then start it again\.$/,
  );
  assert.deepEqual(
    newer.requests.map((request) => request.url),
    [UPDATE.latestUrl],
  );
  assert.equal(newer.requests[0]!.init.redirect, 'error');
  assert.ok(newer.requests[0]!.init.signal);

  for (const [environment, answer] of [
    [{}, latest({ tag_name: 'v9.0.0' })],
    [{ GYBLOS_VERSION: '' }, latest({ tag_name: 'v9.0.0' })],
    [{ GYBLOS_VERSION: 'dev' }, latest({ tag_name: 'v9.0.0' })],
    [
      { GYBLOS_VERSION: '0.1.0-beta.5', GYBLOS_UPDATE_CHECK: '0' },
      latest({ tag_name: 'v9.0.0' }),
    ],
  ] as const) {
    assert.equal(
      await updateNotice(environment, answer.fetch, RUN_MODES.CONTAINER),
      undefined,
    );
    assert.equal(answer.requests.length, 0, JSON.stringify(environment));
  }
  for (const answer of [
    latest({ tag_name: 'v0.1.0-beta.5' }),
    latest({ tag_name: 'v0.1.0-beta.4' }),
    latest({ tag_name: '0.1.0-beta.9' }),
    latest({ tag_name: 7 }),
    latest({}),
    latest({ tag_name: 'v0.1.0-beta.9' }, 403),
    latest({ tag_name: `v0.1.0-beta.9`, padding: 'x'.repeat(UPDATE.maxBytes) }),
  ])
    assert.equal(
      await updateNotice(
        { GYBLOS_VERSION: '0.1.0-beta.5' },
        answer.fetch,
        RUN_MODES.CONTAINER,
      ),
      undefined,
    );
  assert.equal(
    await updateNotice(
      { GYBLOS_VERSION: '0.1.0-beta.5' },
      async () => {
        throw new Error('offline');
      },
      RUN_MODES.CONTAINER,
    ),
    undefined,
  );
});

void test('seller status prints the update line for a released image', () =>
  withHome(async (home) => {
    await daemonReady(home);
    await installUnit(home);
    const github = latest(githubRelease('0.1.0-beta.7'));
    const released = await status(
      home,
      system(home, { fetch: github.fetch }),
      [],
      { GYBLOS_VERSION: '0.1.0-beta.6' },
    );
    assert.match(
      released.stdout,
      /^Update: v0\.1\.0-beta\.7 is available \(this seller runs v0\.1\.0-beta\.6\); install the new release\.$/m,
    );
    const source = await status(home, system(home, { fetch: github.fetch }));
    assert.doesNotMatch(source.stdout, /^Update:/m);
    assert.equal(github.requests.length, 1);
  }));
