import { mkdtemp, rm } from 'node:fs/promises';
import { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { startBuyerPortal } from '@gyblos/buyer/portal-startup';

import { syntheticBuyer } from './buyer-portal-upstream';

export async function portalListenerFixture(
  t: TestContext,
  verifyMs = 30_000,
  deadlines?: { headersMs?: number; requestMs?: number; writeStallMs?: number },
) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-portal-forward-'));
  const upstream = await syntheticBuyer();
  const portal = await startBuyerPortal({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
    timing: { verifyMs, writeStallMs: 60, ...deadlines },
  });
  t.after(async () => {
    portal.force();
    await portal.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { portal, upstream };
}

export function stallFinalWrite(t: TestContext, port: number) {
  let stalled: ServerResponse | undefined;
  const originalWrite = ServerResponse.prototype.write;
  const originalEnd = ServerResponse.prototype.end;
  const prototype = ServerResponse.prototype;
  const writeDescriptor = Object.getOwnPropertyDescriptor(prototype, 'write');
  const endDescriptor = Object.getOwnPropertyDescriptor(prototype, 'end');
  prototype.write = new Proxy(originalWrite, {
    apply(target, response: ServerResponse, args: unknown[]) {
      const value = Reflect.apply(target, response, args);
      if (stalled || response.socket?.localPort !== port) return value;
      stalled = response;
      return false;
    },
  });
  prototype.end = new Proxy(originalEnd, {
    apply(target, response: ServerResponse, args: unknown[]) {
      return response === stalled
        ? response
        : Reflect.apply(target, response, args);
    },
  });
  t.after(() => {
    if (writeDescriptor)
      Object.defineProperty(prototype, 'write', writeDescriptor);
    else Reflect.deleteProperty(prototype, 'write');
    if (endDescriptor) Object.defineProperty(prototype, 'end', endDescriptor);
    else Reflect.deleteProperty(prototype, 'end');
  });
  return () => stalled;
}
