import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_GENESIS, MAINNET_GENESIS } from '@gyblos/config/network';

import { fundFromLabFunder } from '../support/cli-e2e-devnet-funder';

const BUYER = {
  label: 'buyer wallet',
  owner: '7UoRGTRM2dpE3JuAj4QhSy6ykaASYAkVBXfNgyVWMtpG',
  lamports: 10_000_000n,
  tokens: 50_000n,
};

async function withFakeRpc(
  answer: (method: string) => Record<string, unknown>,
  run: (url: string, methods: string[]) => Promise<void>,
) {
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
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({ jsonrpc: '2.0', id: 1, ...answer(method) }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const home = await mkdtemp(join(tmpdir(), 'gyblos-lab-funder-'));
  const previous = process.env.GYBLOS_LAB_HOME;
  process.env.GYBLOS_LAB_HOME = home;
  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`, methods);
  } finally {
    if (previous === undefined) delete process.env.GYBLOS_LAB_HOME;
    else process.env.GYBLOS_LAB_HOME = previous;
    server.close();
    await rm(home, { recursive: true, force: true });
  }
}

void test('the lab funder refuses an RPC that is not devnet before sending', async () => {
  await withFakeRpc(
    (method) =>
      method === 'getGenesisHash'
        ? { result: MAINNET_GENESIS }
        : method === 'getBalance'
          ? { result: { value: 5_000_000_000 } }
          : { result: { value: { amount: '5000000' } } },
    async (url, methods) => {
      await assert.rejects(fundFromLabFunder(url, [BUYER]), /not devnet/);
      assert.deepEqual(methods, ['getGenesisHash']);
    },
  );
});

void test('the lab funder stops when a token balance cannot be read', async () => {
  await withFakeRpc(
    (method) =>
      method === 'getGenesisHash'
        ? { result: DEVNET_GENESIS }
        : method === 'getBalance'
          ? { result: { value: 5_000_000_000 } }
          : { error: { code: 429, message: 'Too many requests' } },
    async (url, methods) => {
      await assert.rejects(
        fundFromLabFunder(url, [BUYER]),
        /getTokenAccountsByOwner/,
      );
      assert.ok(!methods.includes('sendTransaction'));
    },
  );
});
