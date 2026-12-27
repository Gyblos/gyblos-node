// Starts the real local HTTP listener in a temporary buyer home; no seller, wallet or inference is used.
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import test from 'node:test';

import {
  prepareDesktopBuyer,
  startDesktopBuyer,
} from '@gyblos/buyer/desktop-startup';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { PORTS } from '@gyblos/config';

import { home, role } from './support/buyer-init';

function listen(port: number) {
  return startFreeBuyerHttp(
    async () => {
      throw new Error('inference must not run');
    },
    {
      selection: { modelId: 'synthetic', variant: null, quantization: null },
      maxTokens: 1,
    },
    { port },
  );
}

function isolatedListener(initialPort = 0) {
  const requested: number[] = [];
  let boundPort = initialPort;
  return {
    requested,
    async start({ port }: { port: number }) {
      requested.push(port);
      const server = await listen(boundPort);
      boundPort = Number(new URL(server.url).port);
      return server;
    },
  };
}

void test('desktop restarts keep the same dedicated agent API origin', async () => {
  const fixture = await home();
  const listener = isolatedListener();
  const options = {
    environment: fixture.environment,
    prepareRole: async () => role(),
  };
  try {
    const first = await startDesktopBuyer(options, listener.start);
    const original = new URL(first.url).origin;
    await first.close();
    const second = await startDesktopBuyer(options, listener.start);
    try {
      assert.deepEqual(listener.requested, [
        PORTS.desktopBuyer,
        PORTS.desktopBuyer,
      ]);
      assert.equal(new URL(second.url).origin, original);
      assert.notEqual(PORTS.desktopBuyer, PORTS.buyerProxy);
    } finally {
      await second.close();
    }
  } finally {
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

void test('an occupied desktop API port fails closed without choosing a new origin', async (t) => {
  const fixture = await home();
  t.after(() => rm(fixture.directory, { recursive: true, force: true }));
  const existing = await listen(0);
  const listener = isolatedListener(Number(new URL(existing.url).port));
  let started: Awaited<ReturnType<typeof listen>> | undefined;
  try {
    await assert.rejects(
      async () => {
        started = await startDesktopBuyer(
          { environment: fixture.environment, prepareRole: async () => role() },
          listener.start,
        );
      },
      { code: 'EADDRINUSE' },
    );
    assert.deepEqual(listener.requested, [4033]);
  } finally {
    await started?.close();
    await existing.close();
  }
});

void test('cancelling an existing desktop profile before preparation returns never starts a listener', async () => {
  const fixture = await home();
  const controller = new AbortController();
  let starts = 0;
  const options = {
    environment: fixture.environment,
    prepareRole: async () => role(),
  };
  try {
    await prepareDesktopBuyer(options);
    const starting = startDesktopBuyer(
      { ...options, signal: controller.signal },
      async () => {
        starts++;
        return {};
      },
    );
    controller.abort();
    await assert.rejects(starting, { name: 'AbortError' });
    assert.equal(starts, 0);
  } finally {
    await rm(fixture.directory, { recursive: true, force: true });
  }
});
