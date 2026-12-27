// Starts the real local HTTP listener in a temporary buyer home; no seller, wallet or inference is used.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import test, { type TestContext } from 'node:test';

import {
  prepareDesktopBuyer,
  startDesktopBuyer,
} from '@gyblos/buyer/desktop-startup';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { LOCALHOST, PORTS } from '@gyblos/config';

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

async function isolatedListener(t: TestContext, occupied: boolean) {
  const reservation = createServer().listen(0, LOCALHOST);
  await once(reservation, 'listening');
  async function release() {
    if (!reservation.listening) return;
    reservation.close();
    await once(reservation, 'close');
  }
  t.after(release);
  const address = reservation.address();
  assert.ok(address && typeof address === 'object');
  const requested: number[] = [];
  return {
    port: address.port,
    requested,
    async start({ port }: { port: number }) {
      requested.push(port);
      if (!occupied) await release();
      return listen(address.port);
    },
  };
}

void test('desktop restarts keep the same dedicated agent API origin', async (t) => {
  const listener = await isolatedListener(t, false);
  const fixture = await home();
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
      assert.equal(new URL(second.url).port, String(listener.port));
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
  const listener = await isolatedListener(t, true);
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
