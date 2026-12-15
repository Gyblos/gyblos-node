import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';

import { DEVNET_GENESIS } from '@gyblos/config';

import {
  doctor,
  line,
  paidToml,
  scenario,
  withOllama,
} from './support/doctor-fixture';

void test('doctor --online does not read a malformed fee payer balance as a rent shortfall', () =>
  scenario({}, async (run) => {
    await withOllama(run);
    await writeFile(join(run.root, 'config.toml'), paidToml(run));
    const server = createServer((request, response) => {
      let body = '';
      request.on('data', (chunk: Buffer) => {
        body += chunk.toString();
      });
      request.on('end', () => {
        const call = JSON.parse(body) as { id: number; method: string };
        const result =
          call.method === 'getBalance'
            ? { context: { slot: 1 }, value: '0' }
            : {};
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result }));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const { port } = server.address() as AddressInfo;
      const role = join(run.seller, 'role.json');
      const parsed = JSON.parse(await readFile(role, 'utf8')) as {
        rpcUrl: string;
      };
      await writeFile(
        role,
        JSON.stringify({ ...parsed, rpcUrl: `http://127.0.0.1:${port}` }),
      );
      const result = await doctor(
        run,
        ['--online'],
        {},
        {
          feePayerLamports: undefined,
          genesis: async () => DEVNET_GENESIS,
          paymentAccounts: async () => ({ missing: 1, unusable: 0 }),
          openingLamports: async () => 4_723_920n,
        },
      );
      assert.equal(result.code, 0);
      assert.doesNotMatch(result.output, /FEE_PAYER_RENT/);
      assert.match(
        line(result.output, 'payments'),
        /WARN\s+payments\s+PAYMENT_ACCOUNTS_MISSING/,
      );
    } finally {
      server.close();
    }
  }));
