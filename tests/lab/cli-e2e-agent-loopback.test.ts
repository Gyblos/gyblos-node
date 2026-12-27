import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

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

const BACKGROUND =
  '(for n in $(seq 100); do echo "$n" >> beats; sleep 0.1; done) & sleep 0.5';

void test(
  'a program that an agent leaves in the background ends with the agent',
  { skip: loopbackMissing(), timeout: 60_000 },
  async () => {
    const folder = await mkdtemp('/tmp/gyblos-agent-');
    const gateway = await agentGateway(
      `http://${LOCALHOST}:1`,
      join(folder, 's'),
    );
    try {
      const outcome = await onlyLoopback(['/bin/sh', '-c', BACKGROUND], {
        cwd: folder,
        gateway,
        timeoutMs: 30_000,
        env: { PATH: LOOPBACK_PATH },
      });
      assert.equal(outcome.code, 0, outcome.stderr);
      const written = async () => (await stat(join(folder, 'beats'))).size;
      const atExit = await written();
      await delay(500);
      assert.ok(atExit > 0);
      assert.equal(await written(), atExit);
    } finally {
      await gateway.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
);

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
      assert.equal(outcome.code, 0, outcome.stderr);
      const seen: Record<string, unknown> = JSON.parse(outcome.stdout);
      assert.equal(seen.inside, 'buyer');
      assert.ok(
        ['EPERM', 'ENETUNREACH'].includes(String(seen.address)),
        outcome.stdout,
      );
      assert.ok(
        ['ENOTFOUND', 'EAI_AGAIN'].includes(String(seen.name)),
        outcome.stdout,
      );
    } finally {
      await gateway.close();
      await new Promise<void>((done) => buyer.close(() => done()));
      await rm(folder, { recursive: true, force: true });
    }
  },
);
