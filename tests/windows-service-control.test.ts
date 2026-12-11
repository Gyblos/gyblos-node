import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer, type Socket } from 'node:net';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import { SERVICE } from '@gyblos/node-app/constants';
import {
  requestStop,
  servicePipe,
  serviceRun,
} from '@gyblos/node-app/service-run';

import {
  close,
  fixture,
  listen,
  newPipe,
  waitForStarts,
  withRoot,
} from './support/windows-service-pipe';

void test(
  'an idle control connection is closed within its handshake bound',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const running = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const pipe = await servicePipe(service.home);
      assert.ok(pipe);
      const socket = connect(pipe);
      socket.on('error', () => undefined);
      try {
        await once(socket, 'connect');
        const closed = await Promise.race([
          once(socket, 'close').then(() => true),
          delay(SERVICE.controlIdleMs * 2).then(() => false),
        ]);
        assert.equal(closed, true);
      } finally {
        socket.destroy();
        assert.equal(await requestStop(pipe), true);
        assert.equal(await running, 0);
      }
    });
  },
);

void test(
  'control pipes cap connections that have not made a request',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const running = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const pipe = await servicePipe(service.home);
      assert.ok(pipe);
      const sockets: Socket[] = [];
      const closing: Promise<number>[] = [];
      try {
        for (
          let index = 0;
          index <= SERVICE.controlPendingConnections;
          index++
        ) {
          const socket = connect(pipe);
          socket.on('error', () => undefined);
          sockets.push(socket);
          closing.push(once(socket, 'close').then(() => index));
          await once(socket, 'connect');
        }
        const closed = await Promise.race([
          Promise.any(closing),
          delay(SERVICE.controlIdleMs * 2).then(() => -1),
        ]);
        assert.equal(closed, SERVICE.controlPendingConnections);
        assert.equal(await requestStop(pipe, 250).catch(() => false), false);
      } finally {
        for (const socket of sockets) socket.destroy();
        await Promise.allSettled(closing);
        await delay(SERVICE.pipeConnectRetryDelayMs);
        assert.equal(await requestStop(pipe), true);
        assert.equal(await running, 0);
      }
    });
  },
);

void test('a clean close without stop confirmation is not a completed stop', async () => {
  await withRoot(async (root) => {
    const pipe = newPipe();
    const server = createServer((socket) => {
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        if (chunk.trim() === SERVICE.stopRequest) socket.end();
      });
    });
    await listen(server, pipe);
    try {
      await assert.rejects(requestStop(pipe, 250), /did not stop in time/);
    } finally {
      await close(server);
    }
  });
});

void test('an oversized padded stop response is not a completed stop', async () => {
  await withRoot(async (root) => {
    const pipe = newPipe();
    const server = createServer((socket) => {
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        if (chunk.trim() === SERVICE.stopRequest) {
          socket.end(
            `${SERVICE.stopResponse}${' '.repeat(SERVICE.controlResponseMaxBytes)}`,
          );
        }
      });
    });
    await listen(server, pipe);
    try {
      await assert.rejects(requestStop(pipe, 250), /did not stop in time/);
    } finally {
      await close(server);
    }
  });
});

void test('a split oversized padded stop response is not a completed stop', async () => {
  await withRoot(async (root) => {
    const pipe = newPipe();
    const server = createServer((socket) => {
      socket.setEncoding('utf8');
      socket.on('data', async (chunk: string) => {
        if (chunk.trim() !== SERVICE.stopRequest) return;
        socket.write(SERVICE.stopResponse);
        await delay(100);
        socket.end(' '.repeat(SERVICE.controlResponseMaxBytes));
      });
    });
    await listen(server, pipe);
    try {
      await assert.rejects(requestStop(pipe, 500), /did not stop in time/);
    } finally {
      await close(server);
    }
  });
});

void test('a stop connect retry remains inside the stop deadline', async () => {
  const started = Date.now();
  assert.equal(await requestStop(newPipe(), 25), false);
  assert.ok(Date.now() - started < SERVICE.pipeConnectRetryMs);
});

void test(
  'an oversized control request is closed without stopping the seller',
  { timeout: 30_000 },
  async () => {
    await withRoot(async (root) => {
      const service = await fixture(root);
      const running = serviceRun(service.args, { program: service.program });
      await waitForStarts(service.record, 1);
      const pipe = await servicePipe(service.home);
      assert.ok(pipe);
      const socket = connect(pipe);
      socket.on('error', () => undefined);
      await once(socket, 'connect');
      const closing = once(socket, 'close').then(() => true);
      socket.write('x'.repeat(1024));
      const closed = await Promise.race([
        closing,
        delay(SERVICE.controlIdleMs * 2).then(() => false),
      ]);
      try {
        assert.equal(closed, true);
      } finally {
        socket.destroy();
        assert.equal(await requestStop(pipe), true);
        assert.equal(await running, 0);
      }
    });
  },
);
