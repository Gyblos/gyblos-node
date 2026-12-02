import { mkdtemp, rm } from 'node:fs/promises';
import { ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';

import { syntheticBuyer } from './buyer-gateway-upstream';

export async function gatewayListenerFixture(
  t: TestContext,
  verifyMs = 30_000,
  deadlines?: { headersMs?: number; requestMs?: number; writeStallMs?: number },
) {
  const directory = await mkdtemp(join(tmpdir(), 'gyblos-gateway-forward-'));
  const upstream = await syntheticBuyer();
  const gateway = await startBuyerGateway({
    environment: { GYBLOS_HOME: directory },
    port: 0,
    upstreamPort: upstream.port,
    timing: { verifyMs, writeStallMs: 60, ...deadlines },
  });
  t.after(async () => {
    gateway.force();
    await gateway.close();
    await upstream.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { gateway, upstream };
}

export function stallFinalWrite(t: TestContext, port: number) {
  let stalled: ServerResponse | undefined;
  const originalWrite = ServerResponse.prototype.write;
  t.mock.method(
    ServerResponse.prototype,
    'write',
    function (this: ServerResponse, ...args: unknown[]) {
      const value = Reflect.apply(originalWrite, this, args);
      if (stalled || this.socket?.localPort !== port) return value;
      stalled = this;
      return false;
    },
  );
  const originalEnd = ServerResponse.prototype.end;
  t.mock.method(
    ServerResponse.prototype,
    'end',
    function (this: ServerResponse, ...args: unknown[]) {
      return this === stalled ? this : Reflect.apply(originalEnd, this, args);
    },
  );
  return () => stalled;
}
