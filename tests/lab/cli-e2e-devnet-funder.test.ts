import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { fundFromLabFunder } from '../support/cli-e2e-devnet-funder';

void test('the lab funder refuses an RPC that is not devnet before sending', async () => {
  const methods: string[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      const parsed: unknown = JSON.parse(body);
      const method =
        typeof parsed === 'object' && parsed !== null && 'method' in parsed
          ? String(parsed.method)
          : '';
      methods.push(method);
      const result =
        method === 'getGenesisHash'
          ? '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
          : method === 'getBalance'
            ? { value: 5_000_000_000 }
            : method === 'getTokenAccountBalance'
              ? { value: { amount: '5000000' } }
              : 'signature';
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const home = await mkdtemp(join(tmpdir(), 'gyblos-lab-funder-'));
  const previous = process.env.GYBLOS_LAB_HOME;
  process.env.GYBLOS_LAB_HOME = home;
  try {
    const { port } = server.address() as AddressInfo;
    await assert.rejects(
      fundFromLabFunder(`http://127.0.0.1:${port}`, [
        {
          label: 'buyer wallet',
          owner: '7UoRGTRM2dpE3JuAj4QhSy6ykaASYAkVBXfNgyVWMtpG',
          lamports: 10_000_000n,
          tokens: 50_000n,
        },
      ]),
      /not devnet/,
    );
    assert.ok(!methods.includes('sendTransaction'));
  } finally {
    if (previous === undefined) delete process.env.GYBLOS_LAB_HOME;
    else process.env.GYBLOS_LAB_HOME = previous;
    server.close();
    await rm(home, { recursive: true, force: true });
  }
});
