import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtempDisposable, readdir } from 'node:fs/promises';
import { createServer, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';

import { localEngineEndpoint } from './channel-engines';
import { launch } from './channel-qwen-engine';

async function isolated(
  t: TestContext,
  run: (child: TestContext) => Promise<void>,
) {
  await using root = await mkdtempDisposable(join(tmpdir(), 'engine-cleanup-'));
  const sibling = join(root.path, 'sibling');
  await mkdir(sibling);
  const updates = {
    TMPDIR: root.path,
    TEMP: root.path,
    TMP: root.path,
    PATH: sibling,
    OLLAMA_MODELS: sibling,
    GYBLOS_LAB_GGUF: 'synthetic.gguf',
  };
  const original = new Map(
    Object.keys(updates).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, updates);
  try {
    assert.equal(tmpdir(), root.path);
    await t.test('setup failure', run);
    assert.deepEqual(await readdir(root.path), ['sibling']);
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

void test('C03 a missing GGUF setting leaves no engine home', async (t) => {
  await isolated(t, async (child) => {
    delete process.env.GYBLOS_LAB_GGUF;
    await assert.rejects(localEngineEndpoint(child, false), {
      code: 'ERR_ASSERTION',
    });
  });
});

void test('C03 failed model staging removes only the pinned engine home', async (t) => {
  await isolated(t, async (child) => {
    await assert.rejects(launch(child, false), { code: 'ENOENT' });
  });
});

async function startup(t: TestContext, port: number, code: string) {
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, 'listen', function (this: Server) {
    return listen.bind(this)(port, '127.0.0.1');
  });
  const requests = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ data: [{ id: 'local-gguf' }] }),
  );
  await assert.rejects(localEngineEndpoint(t, false), { code });
  assert.equal(requests.mock.callCount(), 0);
}

void test('C03 a missing engine executable fails before probing another process and cleans up', async (t) => {
  await isolated(t, (child) => startup(child, 0, 'ENOENT'));
});

void test('C03 a busy engine endpoint is left alone without attempting inference', async (t) => {
  await using occupied = createServer((socket) => socket.destroy());
  occupied.listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  const address = occupied.address();
  assert.ok(address && typeof address !== 'string');
  await isolated(t, (child) => startup(child, address.port, 'EADDRINUSE'));
  assert.equal(occupied.listening, true);
});
