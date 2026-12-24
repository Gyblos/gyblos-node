import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';

import { LOCALHOST } from '@gyblos/config';

import { agentGateway } from '../support/coding-agents/gateway';
import {
  LOOPBACK_PATH,
  loopbackMissing,
  onlyLoopback,
} from '../support/coding-agents/loopback';

const DOCUMENTATION_ADDRESS = '192.0.2.1';
const PROBE = `
const { connect } = require('node:net');
const attempt = (host, port) => new Promise((resolve) => {
  const socket = connect({ host, port });
  socket.setTimeout(5000, () => { socket.destroy(); resolve('timeout'); });
  socket.on('connect', () => { socket.destroy(); resolve('connected'); });
  socket.on('error', (error) => resolve(error.code));
});
void (async () => {
  const inside = await fetch(process.env.INSIDE).then((reply) => reply.text());
  const address = await attempt(process.env.OUTSIDE, 443);
  const name = await attempt('example.com', 443);
  console.log(JSON.stringify({ inside, address, name }));
})();
`;

void test(
  'a coding agent under test reaches the buyer and nothing outside this computer',
  { skip: loopbackMissing(), timeout: 60_000 },
  async () => {
    const buyer = createServer((_request, response) => response.end('buyer'));
    await new Promise<void>((done) => buyer.listen(0, LOCALHOST, done));
    const { port } = buyer.address() as AddressInfo;
    const folder = await mkdtemp('/tmp/gyblos-agent-');
    const gateway = await agentGateway(
      `http://${LOCALHOST}:${port}`,
      join(folder, 's'),
    );
    try {
      const outcome = await onlyLoopback([process.execPath, '-e', PROBE], {
        cwd: folder,
        gateway,
        timeoutMs: 30_000,
        env: {
          PATH: LOOPBACK_PATH,
          INSIDE: gateway.origin,
          OUTSIDE: DOCUMENTATION_ADDRESS,
        },
      });
      assert.equal(outcome.code, 0, outcome.output);
      const seen: Record<string, unknown> = JSON.parse(outcome.output);
      assert.equal(seen.inside, 'buyer');
      assert.ok(
        ['EPERM', 'ENETUNREACH'].includes(String(seen.address)),
        outcome.output,
      );
      assert.ok(
        ['ENOTFOUND', 'EAI_AGAIN', 'EPERM'].includes(String(seen.name)),
        outcome.output,
      );
    } finally {
      await gateway.close();
      await new Promise<void>((done) => buyer.close(() => done()));
      await rm(folder, { recursive: true, force: true });
    }
  },
);
