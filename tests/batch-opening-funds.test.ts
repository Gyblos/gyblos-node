import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import {
  inspectBatchSession,
  openingFundsRequirement,
  requireOpeningFunds,
  rpcOpeningFunds,
  selfFundedOpeningFunds,
  type OpeningFundsReader,
} from '@gyblos/payments-upto/batch-session';
import { rateLimitedSolanaRpc } from '@gyblos/payments-upto/rpc-rate-limit';
import { SESSION_CODES } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

const FEE_PAYER = 'fee-payer-under-test';
const FEE_PAYER_ADDRESS = 'So11111111111111111111111111111111111111112';
const CHANNEL_RENT = 100n;
const TOKEN_RENT = 200n;
const RESERVE = 50n;
const FEE_BUDGET = 12_000n;
const REQUIRED = CHANNEL_RENT + TOKEN_RENT + RESERVE + FEE_BUDGET;

function rentFor(bytes: number): bigint {
  if (bytes === 256) return CHANNEL_RENT;
  if (bytes === 165) return TOKEN_RENT;
  return RESERVE;
}

function reader(balance: bigint, asked: number[] = []): OpeningFundsReader {
  return {
    balance: async () => balance,
    rentExemption: async (bytes) => {
      asked.push(bytes);
      return rentFor(bytes);
    },
  };
}

function liveReader(balance: () => bigint): OpeningFundsReader {
  return {
    balance: async () => balance(),
    rentExemption: async (bytes) => rentFor(bytes),
  };
}

void test('the opening requirement is the rent of the channel and its token account, the fee payer reserve and the fee budget', async () => {
  const asked: number[] = [];
  assert.equal(await openingFundsRequirement(reader(0n, asked)), REQUIRED);
  assert.deepEqual(
    asked.sort((a, b) => a - b),
    [0, 165, 256],
  );
});

void test('a fee payer that cannot cover the opening and keep its own rent-exempt minimum is refused with its own code', async () => {
  await assert.rejects(requireOpeningFunds(reader(REQUIRED - 1n), FEE_PAYER), {
    code: SESSION_CODES.FEE_PAYER_RENT,
  });
  await requireOpeningFunds(reader(REQUIRED), FEE_PAYER);
});

void test('a fee payer balance the RPC cannot read refuses with an unavailable code, never a guess', async () => {
  const unreadable: OpeningFundsReader = {
    balance: async () => {
      throw new Error('rpc down');
    },
    rentExemption: async () => 1n,
  };
  await assert.rejects(requireOpeningFunds(unreadable, FEE_PAYER), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});

void test('a seller whose fee payer cannot pay the channel rent refuses the opening before any deposit settles', async (t) => {
  const rig = await sessionRig({
    openingFunds: () => requireOpeningFunds(reader(1_000n), FEE_PAYER),
  });
  t.after(rig.dispose);
  await assert.rejects(rig.open(), { code: SESSION_CODES.FEE_PAYER_RENT });
  assert.deepEqual(rig.calls, []);
});

void test('the self-funded policy reads the named fee payer through the RPC it is given and refuses it while short', async (t) => {
  const rent = 1_000;
  const required = 3 * rent + Number(FEE_BUDGET);
  let balance = required - 1;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      const call = JSON.parse(body) as {
        id: number;
        method: string;
        params: unknown[];
      };
      const result =
        call.method === 'getBalance'
          ? { context: { slot: 1 }, value: balance }
          : rent;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address() as AddressInfo;
  const policy = selfFundedOpeningFunds({
    rpc: rateLimitedSolanaRpc(`http://127.0.0.1:${port}`),
    feePayer: FEE_PAYER_ADDRESS,
  });
  await assert.rejects(policy(), { code: SESSION_CODES.FEE_PAYER_RENT });
  balance += 1;
  await policy();
});

void test('an RPC answer whose balance or rent is not a non-negative integer is unavailable, never a pass', async (t) => {
  let balance: unknown;
  let rent: unknown = 1_000;
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      const call = JSON.parse(body) as { id: number; method: string };
      const result =
        call.method === 'getBalance'
          ? { context: { slot: 1 }, value: balance }
          : rent;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ jsonrpc: '2.0', id: call.id, result }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address() as AddressInfo;
  const policy = () =>
    requireOpeningFunds(
      rpcOpeningFunds(rateLimitedSolanaRpc(`http://127.0.0.1:${port}`)),
      FEE_PAYER_ADDRESS,
    );
  balance = undefined;
  await assert.rejects(policy(), { code: SESSION_CODES.UNAVAILABLE });
  balance = 'many';
  await assert.rejects(policy(), { code: SESSION_CODES.UNAVAILABLE });
  balance = Number(REQUIRED * 10n);
  rent = '1000';
  await assert.rejects(policy(), { code: SESSION_CODES.UNAVAILABLE });
});

void test('a seller whose fee payer covers the opening settles it as before', async (t) => {
  const rig = await sessionRig({
    openingFunds: () => requireOpeningFunds(reader(REQUIRED), FEE_PAYER),
  });
  t.after(rig.dispose);
  await rig.open();
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('a stored opening whose earlier deposit may still land is not settled again and is not refused as never sent', async (t) => {
  let balance = REQUIRED;
  const rig = await sessionRig({
    openingFunds: () =>
      requireOpeningFunds(
        liveReader(() => balance),
        FEE_PAYER,
      ),
  });
  t.after(rig.dispose);
  const inner = rig.sellerOptions.facilitator;
  let deposits = 0;
  rig.sellerOptions.facilitator = async (pending, channel) => {
    const facilitator = await inner(pending, channel);
    return {
      verify: facilitator.verify.bind(facilitator),
      settle: () => {
        deposits += 1;
        return new Promise<never>(() => {});
      },
    };
  };
  rig.sellerOptions.operationMs = 200;
  rig.sellerOptions.openingConfirmMs = 0;
  await rig.restart();
  const payload = await rig.buyer.open();
  await assert.rejects(rig.seller().open(payload));
  assert.equal(deposits, 1);
  balance = REQUIRED - 1n;
  await assert.rejects(rig.seller().open(payload), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.equal(deposits, 1);
});

void test('a refused opening leaves an empty released preparation, so it holds no slot', async (t) => {
  const rig = await sessionRig({
    openingFunds: () =>
      requireOpeningFunds(
        liveReader(() => 1_000n),
        FEE_PAYER,
      ),
  });
  t.after(rig.dispose);
  await assert.rejects(rig.open(), { code: SESSION_CODES.FEE_PAYER_RENT });
  assert.equal(
    (await inspectBatchSession(rig.sellerOptions.paths))?.released,
    true,
  );
});
