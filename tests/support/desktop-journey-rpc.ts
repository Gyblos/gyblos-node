import { createServer } from 'node:http';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';

import { CLI_E2E_WRITE_METHODS } from './cli-e2e-constants';

function writes(body: string) {
  const parsed: unknown = JSON.parse(body);
  const calls: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  return calls.some(
    (call) =>
      typeof call === 'object' &&
      call !== null &&
      'method' in call &&
      CLI_E2E_WRITE_METHODS.includes(String(call.method)),
  );
}

export const JOURNEY_APP_PATH = '/app';

export async function journeyRpc(chain: string) {
  let refuseEvery = 0;
  let reads = 0;
  let refused = 0;
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const parts: Uint8Array[] = [];
      for await (const part of incoming) parts.push(part);
      const body = Buffer.concat(parts).toString('utf8');
      if (!writes(body) && refuseEvery > 0 && ++reads % refuseEvery === 0) {
        refused++;
        outgoing.writeHead(HTTP_STATUS.tooManyRequests).end();
        return;
      }
      const reply = await fetch(chain + JOURNEY_APP_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      outgoing
        .writeHead(reply.status, { 'content-type': 'application/json' })
        .end(await reply.text());
    })().catch(() => outgoing.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, LOCALHOST, resolve));
  const location = server.address();
  if (!location || typeof location === 'string')
    throw new Error('The journey RPC has no port.');
  return {
    url: `http://${LOCALHOST}:${location.port}`,
    refuseEvery: (count: number) => (refuseEvery = count),
    refused: () => refused,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
