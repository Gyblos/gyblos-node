import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';

import { runClient } from './gateway-coding-clients';

export async function throughGateway(
  input: Omit<Parameters<typeof runClient>[0], 'port'>,
  post: (path: string, init: RequestInit) => Promise<Response> | Response,
) {
  const { tool } = input.agent;
  const endpoint =
    tool === 'claude'
      ? '/v1/messages'
      : tool === 'codex'
        ? '/v1/responses'
        : '/v1/chat/completions';
  const statuses: number[] = [];
  const server = createServer(async (req, res) => {
    try {
      const path = req.url ?? '';
      if (req.method !== 'POST' || path.split('?')[0] !== endpoint) {
        res.writeHead(404).end();
        return;
      }
      if (
        req.headers.authorization !== 'Bearer ' + input.key &&
        req.headers['x-api-key'] !== input.key
      ) {
        res.writeHead(401).end();
        return;
      }
      const headers = new Headers();
      for (const name of [
        'authorization',
        'x-api-key',
        'accept',
        'content-type',
      ]) {
        const value = req.headers[name];
        if (typeof value === 'string') headers.set(name, value);
      }
      const parts: Buffer[] = [];
      let bytes = 0;
      for await (const part of req) {
        bytes += part.length;
        if (bytes > 512 * 1024) {
          res.writeHead(413).end();
          return;
        }
        parts.push(part);
      }
      const reply = await post(path, {
        method: 'POST',
        headers,
        body: Buffer.concat(parts),
      });
      statuses.push(reply.status);
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      if (reply.body) for await (const part of reply.body) res.write(part);
      res.end();
    } catch {
      statuses.push(500);
      res.destroy();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const result = await runClient({ ...input, port: address.port });
    return { result, statuses, endpoint };
  } finally {
    const closed = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    server.closeAllConnections();
    await closed;
  }
}
