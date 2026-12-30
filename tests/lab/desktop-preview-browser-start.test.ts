import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { DevToolsSocket } from '../../lab/tools/desktop-preview/devtools-socket';
import { render } from '../../lab/tools/desktop-preview/preview-render';
import { testPages } from '../../lab/tools/desktop-preview/test-pages';

const WIDTH = 720;
const SILENT = '/devtools/browser/silent';
const ANSWERS = '/devtools/browser/answers';
const EXITS = 'exit';
type Start = typeof EXITS | typeof SILENT | typeof ANSWERS;
const PAGE = new URL('about:blank');
const sharedPage = testPages(WIDTH);

function standInSockets() {
  let opened = 0;
  class StandInSocket extends EventTarget {
    constructor(url: string) {
      super();
      if (!url.endsWith(ANSWERS)) return;
      opened++;
      setImmediate(() => this.dispatchEvent(new Event('open')));
    }
    send() {
      this.close();
    }
    close() {
      setImmediate(() => this.dispatchEvent(new Event('close')));
    }
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
  assert.ok(previous);
  Object.defineProperty(globalThis, 'WebSocket', {
    ...previous,
    value: StandInSocket,
  });
  return {
    opened: () => opened,
    restore: () => Object.defineProperty(globalThis, 'WebSocket', previous),
  };
}

const running = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function browserStarts(
  t: TestContext,
  first: Start,
  second: Start = ANSWERS,
) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gyb-browser-'));
  const sockets = standInSockets();
  const previous = process.env.CHROME_BIN;
  t.after(async () => {
    if (previous === undefined) delete process.env.CHROME_BIN;
    else process.env.CHROME_BIN = previous;
    sockets.restore();
    await rm(root, { recursive: true, force: true });
  });
  const starts = join(root, 'starts');
  const browser = join(root, 'browser.sh');
  const announce = (path: Start) =>
    path === EXITS
      ? 'exit 17'
      : `echo 'DevTools listening on ws://127.0.0.1:9${path}' >&2`;
  await writeFile(
    browser,
    [
      '#!/bin/sh',
      `echo "$$ $*" >> '${starts}'`,
      `if [ "$(wc -l < '${starts}')" -eq 1 ]; then`,
      announce(first),
      'else',
      announce(second),
      'fi',
      'exec sleep 60',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  process.env.CHROME_BIN = browser;
  return {
    root,
    opened: sockets.opened,
    browsers: async () =>
      (await readFile(starts, 'utf8'))
        .trimEnd()
        .split('\n')
        .map((line) => ({
          profile: /--user-data-dir=(\S+)/.exec(line)?.[1],
          running: running(Number.parseInt(line, 10)),
          mockKeychain: line.split(' ').includes('--use-mock-keychain'),
        })),
  };
}

void test('a browser whose connection never opens is stopped and replaced once by a fresh browser', async (t) => {
  const { root, opened, browsers } = await browserStarts(t, SILENT);
  await assert.rejects(
    render(root, PAGE, WIDTH),
    /^Error: DevTools websocket closed$/,
  );
  assert.equal(opened(), 1);
  const started = await browsers();
  assert.deepEqual(
    started.map((browser) => browser.running),
    [false, false],
  );
  assert.notEqual(started[0]?.profile, started[1]?.profile);
});

void test('an early Chrome exit and a silent replacement exhaust the same two startup attempts', async (t) => {
  const { root, opened, browsers } = await browserStarts(t, EXITS, SILENT);
  await assert.rejects(
    render(root, PAGE, WIDTH),
    /^Error: DevTools websocket failed$/,
  );
  assert.equal(opened(), 0);
  assert.deepEqual(
    (await browsers()).map((browser) => browser.running),
    [false, false],
  );
});

void test('a failure after the connection opened never starts another browser', async (t) => {
  const { root, opened, browsers } = await browserStarts(t, ANSWERS);
  await assert.rejects(
    render(root, PAGE, WIDTH),
    /^Error: DevTools websocket closed$/,
  );
  assert.equal(opened(), 1);
  assert.deepEqual(
    (await browsers()).map((browser) => browser.running),
    [false],
  );
});

void test('every preview browser start leaves the system keychain alone', async (t) => {
  const { root, browsers } = await browserStarts(t, EXITS);
  await assert.rejects(render(root, PAGE, WIDTH));
  assert.deepEqual(
    (await browsers()).map((browser) => browser.mockKeychain),
    [true, true],
  );
});

void test('a disconnected shared browser is replaced only for the next visit', async (t) => {
  const { opened, browsers } = await browserStarts(t, ANSWERS);
  const lost = /^Error: DevTools websocket closed$/;
  await assert.rejects(sharedPage(PAGE), lost);
  assert.equal(opened(), 1);
  await assert.rejects(sharedPage(PAGE), lost);
  assert.equal(opened(), 2);
  const started = await browsers();
  assert.notEqual(started[0]?.profile, started[1]?.profile);
  assert.deepEqual(
    started.map((browser) => browser.running),
    [false, false],
  );
});

void test('a failed preview keeps its original cause when context disposal also fails', async (t) => {
  const sockets = standInSockets();
  t.after(() => {
    sockets.restore();
  });
  const browser = await DevToolsSocket.connect(ANSWERS);
  t.after(() => browser.close());
  const visit = new Error('page failed');
  t.mock.method(browser, 'command', async (method: string) => {
    if (method === 'Target.disposeBrowserContext')
      throw new Error('cleanup canary');
    return { browserContextId: 'preview' };
  });
  await assert.rejects(
    browser.isolated(async () => {
      throw visit;
    }),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.equal(error.cause, visit);
      assert.deepEqual(error.errors, [
        visit,
        new Error('Browser context cleanup failed'),
      ]);
      return true;
    },
  );
});
