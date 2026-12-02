import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { startBuyerGateway } from '@gyblos/buyer/gateway-startup';

import { syntheticBuyer } from './support/buyer-gateway-upstream';

void test(
  'a downstream write stall drops only the client and drains the remaining buyer bytes',
  { timeout: 20_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'gateway-stall-'));
    const buyer = await syntheticBuyer();
    let seenStall: (() => void) | undefined;
    const stalled = new Promise<void>((resolve) => {
      seenStall = resolve;
    });
    let completed: (() => void) | undefined;
    const drained = new Promise<void>((resolve) => {
      completed = resolve;
    });
    const gateway = await startBuyerGateway({
      environment: { GYBLOS_HOME: directory },
      port: 0,
      upstreamPort: buyer.port,
      timing: { writeStallMs: 100 },
      diagnosticSink: (record) => {
        if (record.code === 'GATEWAY_CLIENT_WRITE_STALL') seenStall?.();
        if (record.code === 'GATEWAY_FORWARDED') completed?.();
      },
    });
    const client = request(
      gateway.url + '/v1/responses',
      { method: 'POST', headers: { 'x-api-key': 'gyb_' + 'A'.repeat(43) } },
      (incoming) => {
        incoming.on('error', () => undefined);
        incoming.pause();
      },
    );
    client.on('error', () => undefined);
    t.after(async () => {
      client.destroy();
      gateway.force();
      await gateway.close();
      await buyer.close();
      await rm(directory, { recursive: true, force: true });
    });
    let upstreamClosed = false;
    buyer.setHandler(async (_req, res) => {
      res.once('close', () => {
        upstreamClosed = true;
      });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      const chunk = Buffer.alloc(64 * 1024);
      for (let i = 0; i < 512; i++) {
        if (!res.write(chunk)) await once(res, 'drain');
      }
      await stalled;
      res.end();
    });
    client.end('{}');
    await stalled;
    assert.equal(upstreamClosed, false);
    await drained;
    assert.equal(buyer.forwarded().length, 1);
  },
);
