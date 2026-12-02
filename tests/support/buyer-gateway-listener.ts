import { mkdtemp, rm } from 'node:fs/promises';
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
