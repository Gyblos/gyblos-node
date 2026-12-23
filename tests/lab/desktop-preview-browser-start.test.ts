import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';

import {
  captureScreenshot,
  render,
} from '../../lab/tools/desktop-preview/preview-render';

const WIDTH = 720;
const chrome = process.env.CHROME_BIN || 'google-chrome';
function chromeAvailable() {
  try {
    execFileSync(chrome, ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const options = {
  skip: chromeAvailable() ? false : 'Chrome is unavailable',
  timeout: 180_000,
};

async function silentStarts(t: TestContext, count: number) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gyb-browser-'));
  t.after(() =>
    rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  );
  const held = new Set<Socket>();
  const silent = createServer((socket) => {
    held.add(socket);
    socket.on('error', () => undefined);
  });
  silent.listen(0, '127.0.0.1');
  await once(silent, 'listening');
  t.after(() => {
    for (const socket of held) socket.destroy();
    silent.close();
  });
  const address = silent.address();
  assert.ok(address && typeof address === 'object');
  const starts = join(root, 'starts');
  const browser = join(root, 'browser.sh');
  await writeFile(
    browser,
    [
      '#!/bin/sh',
      `echo "$*" >> '${starts}'`,
      `if [ "$(wc -l < '${starts}')" -le ${count} ]; then`,
      `  echo 'DevTools listening on ws://127.0.0.1:${address.port}/devtools/browser/silent' >&2`,
      '  exec sleep 60',
      'fi',
      `exec '${chrome}' "$@"`,
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  const previous = process.env.CHROME_BIN;
  process.env.CHROME_BIN = browser;
  t.after(() => {
    if (previous === undefined) delete process.env.CHROME_BIN;
    else process.env.CHROME_BIN = previous;
  });
  const page = join(root, 'page.html');
  await writeFile(page, '<div id="root"><p>synthetic page</p></div>');
  return {
    root,
    url: pathToFileURL(page),
    profiles: async () =>
      (await readFile(starts, 'utf8'))
        .trimEnd()
        .split('\n')
        .map((line) => /--user-data-dir=(\S+)/.exec(line)?.[1]),
  };
}

void test(
  'a browser whose connection never opens is replaced once by a fresh browser',
  options,
  async (t) => {
    const { root, url, profiles } = await silentStarts(t, 1);
    assert.match(await render(root, url, WIDTH), /synthetic page/);
    const used = await profiles();
    assert.equal(used.length, 2);
    assert.notEqual(used[0], used[1]);
  },
);

void test(
  'a second browser whose connection never opens ends the capture',
  options,
  async (t) => {
    const { root, url, profiles } = await silentStarts(t, 2);
    await assert.rejects(
      render(root, url, WIDTH),
      /^Error: DevTools websocket failed$/,
    );
    assert.equal((await profiles()).length, 2);
  },
);

void test(
  'a failure after the connection opened never starts another browser',
  options,
  async (t) => {
    const { root, url, profiles } = await silentStarts(t, 0);
    await assert.rejects(
      captureScreenshot(root, url, WIDTH, join(root, 'absent', 'shot.png')),
      { code: 'ENOENT' },
    );
    assert.equal((await profiles()).length, 1);
  },
);
