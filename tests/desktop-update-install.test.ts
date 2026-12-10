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
import { join } from 'node:path';
import test from 'node:test';

import { DESKTOP_UPDATE } from '@gyblos/desktop/constants';
import {
  applyDesktopUpdate,
  extractDesktopUpdate,
  verifyDesktopBundle,
} from '@gyblos/desktop/update-bundle';
import {
  checkDesktopUpdate,
  DesktopUpdateError,
  type DesktopArchive,
} from '@gyblos/desktop/update-check';
import { downloadDesktopUpdate } from '@gyblos/desktop/update-download';

const tag = '0.1.0-beta.18';
const base = 'gyblos-desktop-' + tag + '-darwin-arm64';
const page =
  'https://github.com/Gyblos/gyblos-node/releases/download/v' + tag + '/';
const url = (name: string) => page + name;
const requirement =
  'anchor apple generic and identifier "com.gyblos.desktop" and certificate leaf[subject.OU] = "4C8PN44PYA"';
const asset = (name: string, size: number, href = url(name)) => ({
  name,
  size,
  browser_download_url: href,
});
const releaseBody = (assets: unknown[]) => ({
  tag_name: 'v' + tag,
  draft: false,
  assets,
});
const jsonFetch = (body: unknown) =>
  (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as typeof fetch;

const archiveBytes = Buffer.from('synthetic archive bytes');
const digest = createHash('sha256').update(archiveBytes).digest('hex');
const archive: DesktopArchive = {
  name: base + '.zip',
  url: url(base + '.zip'),
  checksumUrl: url(base + '.zip.sha256'),
  size: archiveBytes.length,
};

function routes(
  map: Record<string, () => Response>,
  seen: { href: string; redirect?: RequestRedirect }[] = [],
) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = String(input);
    seen.push({ href, redirect: init?.redirect });
    const route = map[href];
    if (!route) throw new Error('unexpected request ' + href);
    return route();
  }) as typeof fetch;
}

const bytes = (body: Buffer) => () =>
  new Response(new Uint8Array(body), { status: 200 });
const checksum =
  (hash: string, name = archive.name) =>
  () =>
    new Response(hash + '  ' + name + '\n', { status: 200 });

async function scratch() {
  return mkdtemp(join(tmpdir(), 'gyblos-update-test-'));
}

void test('desktop update offers the in-app install only for the macOS archive with a same-release checksum', async () => {
  const sized = (name: string) => asset(name, 128060473);
  const full = await checkDesktopUpdate(
    '0.1.0-beta.17',
    'darwin',
    'arm64',
    jsonFetch(
      releaseBody([sized(base + '.zip'), asset(base + '.zip.sha256', 112)]),
    ),
  );
  assert.equal(full.available, tag);
  assert.equal(full.installable, true);
  assert.deepEqual(full.archive, {
    name: base + '.zip',
    url: url(base + '.zip'),
    checksumUrl: url(base + '.zip.sha256'),
    size: 128060473,
  });

  const noChecksum = await checkDesktopUpdate(
    '0.1.0-beta.17',
    'darwin',
    'arm64',
    jsonFetch(releaseBody([sized(base + '.zip')])),
  );
  assert.equal(noChecksum.available, tag);
  assert.equal(noChecksum.installable, false);
  assert.equal(noChecksum.archive, null);

  const elsewhere = await checkDesktopUpdate(
    '0.1.0-beta.17',
    'darwin',
    'arm64',
    jsonFetch(
      releaseBody([
        asset(base + '.zip', 128060473, 'https://example.com/' + base + '.zip'),
        asset(base + '.zip.sha256', 112),
      ]),
    ),
  );
  assert.equal(elsewhere.installable, false);

  const oversized = await checkDesktopUpdate(
    '0.1.0-beta.17',
    'darwin',
    'arm64',
    jsonFetch(
      releaseBody([
        asset(base + '.zip', DESKTOP_UPDATE.MAX_ARCHIVE_BYTES + 1),
        asset(base + '.zip.sha256', 112),
      ]),
    ),
  );
  assert.equal(oversized.installable, false);

  const linux = await checkDesktopUpdate(
    '0.1.0-beta.17',
    'linux',
    'x64',
    jsonFetch(
      releaseBody([
        asset('gyblos-desktop-' + tag + '-linux-x64.tar.gz', 133066763),
      ]),
    ),
  );
  assert.equal(linux.available, tag);
  assert.equal(linux.installable, false);
  assert.equal(linux.archive, null);
});

void test('desktop update download accepts the release archive only when its bytes match the checksum', async () => {
  const dir = await scratch();
  try {
    const seen: { href: string; redirect?: RequestRedirect }[] = [];
    const path = await downloadDesktopUpdate({
      version: tag,
      archive,
      dir,
      request: routes(
        {
          [archive.checksumUrl]: checksum(digest),
          [archive.url]: bytes(archiveBytes),
        },
        seen,
      ),
      signal: new AbortController().signal,
      progress: () => {},
    });
    assert.deepEqual(await readFile(path), archiveBytes);
    assert.ok(seen.every((call) => call.redirect === 'manual'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('desktop update download removes bytes whose checksum does not match or names another file', async () => {
  for (const line of ['0'.repeat(64), digest]) {
    const dir = await scratch();
    try {
      const name = line === digest ? 'other.zip' : archive.name;
      await assert.rejects(
        downloadDesktopUpdate({
          version: tag,
          archive,
          dir,
          request: routes({
            [archive.checksumUrl]: checksum(line, name),
            [archive.url]: bytes(archiveBytes),
          }),
          signal: new AbortController().signal,
          progress: () => {},
        }),
        (error: unknown) =>
          error instanceof DesktopUpdateError &&
          error.reason === DESKTOP_UPDATE.FAILURE.VERIFY,
      );
      assert.deepEqual(await readdir(dir), []);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

void test('desktop update download follows only GitHub asset redirects and reports bounded progress', async () => {
  const dir = await scratch();
  try {
    const seen: { href: string; redirect?: RequestRedirect }[] = [];
    const progress: number[] = [];
    const storage =
      'https://objects.githubusercontent.com/github-production-release-asset/synthetic?sig=1';
    await downloadDesktopUpdate({
      version: tag,
      archive,
      dir,
      request: routes(
        {
          [archive.checksumUrl]: checksum(digest),
          [archive.url]: () =>
            new Response(null, { status: 302, headers: { location: storage } }),
          [storage]: bytes(archiveBytes),
        },
        seen,
      ),
      signal: new AbortController().signal,
      progress: (value) => progress.push(value),
    });
    assert.equal(seen.at(-1)?.href, storage);
    assert.ok(progress.length > 0);
    assert.ok(progress.every((value) => value >= 0 && value <= 99));
    assert.deepEqual(
      progress,
      [...progress].sort((a, b) => a - b),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('desktop update download refuses redirects outside GitHub and oversized bodies before installing', async () => {
  const dir = await scratch();
  try {
    const seen: { href: string; redirect?: RequestRedirect }[] = [];
    await assert.rejects(
      downloadDesktopUpdate({
        version: tag,
        archive,
        dir,
        request: routes(
          {
            [archive.checksumUrl]: checksum(digest),
            [archive.url]: () =>
              new Response(null, {
                status: 302,
                headers: { location: 'https://evil.example/archive.zip' },
              }),
          },
          seen,
        ),
        signal: new AbortController().signal,
        progress: () => {},
      }),
      (error: unknown) =>
        error instanceof DesktopUpdateError &&
        error.reason === DESKTOP_UPDATE.FAILURE.DOWNLOAD,
    );
    assert.ok(!seen.some((call) => call.href.includes('evil.example')));
    assert.deepEqual(await readdir(dir), []);

    const longer = Buffer.concat([archiveBytes, Buffer.from('extra')]);
    await assert.rejects(
      downloadDesktopUpdate({
        version: tag,
        archive,
        dir,
        request: routes({
          [archive.checksumUrl]: checksum(digest),
          [archive.url]: bytes(longer),
        }),
        signal: new AbortController().signal,
        progress: () => {},
      }),
      (error: unknown) =>
        error instanceof DesktopUpdateError &&
        error.reason === DESKTOP_UPDATE.FAILURE.DOWNLOAD,
    );
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

void test('desktop update download stops reading a checksum body that is too large', async () => {
  const dir = await scratch();
  let cancelled = false;
  try {
    await assert.rejects(
      downloadDesktopUpdate({
        version: tag,
        archive,
        dir,
        request: routes({
          [archive.checksumUrl]: () =>
            new Response(
              new ReadableStream<Uint8Array>({
                pull(controller) {
                  controller.enqueue(new Uint8Array(2048));
                },
                cancel() {
                  cancelled = true;
                },
              }),
              { status: 200 },
            ),
        }),
        signal: new AbortController().signal,
        progress: () => {},
      }),
      (error: unknown) =>
        error instanceof DesktopUpdateError &&
        error.reason === DESKTOP_UPDATE.FAILURE.VERIFY,
    );
    assert.equal(cancelled, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
