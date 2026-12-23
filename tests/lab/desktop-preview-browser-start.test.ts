import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { test, type TestContext } from 'node:test';

import { render } from '../../lab/tools/desktop-preview/preview-render';

const WIDTH = 720;
const SILENT = '/devtools/browser/silent';
const ANSWERS = '/devtools/browser/answers';
const WEBSOCKET_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PAGE = new URL('about:blank');

async function devtoolsServer() {
  const held = new Set<Duplex>();
  let opened = 0;
  const server = createServer();
  server.on('upgrade', (request, socket) => {
    held.add(socket);
    socket.on('error', () => undefined);
    if (request.url !== ANSWERS) return;
    opened++;
    const accept = createHash('sha1')
      .update(request.headers['sec-websocket-key'] + WEBSOCKET_GUID)
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n' +
        `Connection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.once('data', () => socket.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    port: address.port,
    opened: () => opened,
    close() {
      for (const socket of held) socket.destroy();
      server.close();
    },
  };
}

const running = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

async function silentStarts(t: TestContext, count: number) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'gyb-browser-'));
  const devtools = await devtoolsServer();
  const previous = process.env.CHROME_BIN;
  t.after(async () => {
    if (previous === undefined) delete process.env.CHROME_BIN;
    else process.env.CHROME_BIN = previous;
    devtools.close();
    await rm(root, { recursive: true, force: true });
  });
  const starts = join(root, 'starts');
  const browser = join(root, 'browser.sh');
  const announce = (path: string) =>
    `echo 'DevTools listening on ws://127.0.0.1:${devtools.port}${path}' >&2`;
  await writeFile(
    browser,
    [
      '#!/bin/sh',
      `echo "$$ $*" >> '${starts}'`,
      `if [ "$(wc -l < '${starts}')" -le ${count} ]; then`,
      announce(SILENT),
      'else',
      announce(ANSWERS),
      'fi',
      'exec sleep 60',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  process.env.CHROME_BIN = browser;
  return {
    root,
    opened: devtools.opened,
    browsers: async () =>
      (await readFile(starts, 'utf8'))
        .trimEnd()
        .split('\n')
        .map((line) => ({
          profile: /--user-data-dir=(\S+)/.exec(line)?.[1],
          running: running(Number.parseInt(line, 10)),
        })),
  };
}

void test('a browser whose connection never opens is stopped and replaced once by a fresh browser', async (t) => {
  const { root, opened, browsers } = await silentStarts(t, 1);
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

void test('a second browser whose connection never opens ends the capture', async (t) => {
  const { root, opened, browsers } = await silentStarts(t, 2);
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
  const { root, opened, browsers } = await silentStarts(t, 0);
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
