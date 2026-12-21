import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';

import {
  inspectBatchSession,
  openingFundsRequirement,
  rpcOpeningFunds,
} from '@gyblos/payments-upto/batch-session';
import { rateLimitedSolanaRpc } from '@gyblos/payments-upto/rpc-rate-limit';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';

import { sessionRig } from './support/batch-session';

type OpeningFunds = ReturnType<typeof rpcOpeningFunds>;

const FEE_PAYER_ADDRESS = 'So11111111111111111111111111111111111111112';
const CHANNEL_RENT = 100n;
const TOKEN_RENT = 200n;
const RESERVE = 50n;
const FEE_BUDGET = 12_000n;
const REQUIRED = CHANNEL_RENT + TOKEN_RENT + RESERVE + FEE_BUDGET;

const signal = () => AbortSignal.timeout(5_000);

function rentFor(bytes: number): bigint {
  if (bytes === 256) return CHANNEL_RENT;
  if (bytes === 165) return TOKEN_RENT;
  return RESERVE;
}

function rentReader(asked: number[]): OpeningFunds {
  return {
    balance: async () => 0n,
    rentExemption: async (bytes) => {
      asked.push(bytes);
      return rentFor(bytes);
    },
  };
}

async function rpcUrl(
  t: TestContext,
  answer: (method: string) => unknown,
): Promise<string> {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on('end', () => {
      const call = JSON.parse(body) as { id: number; method: string };
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: call.id,
          result: answer(call.method),
        }),
      );
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

void test('the opening requirement is the rent of the channel and its token account, the fee payer reserve and the fee budget', async () => {
  const asked: number[] = [];
  assert.equal(await openingFundsRequirement(rentReader(asked)), REQUIRED);
  assert.deepEqual(
    asked.sort((a, b) => a - b),
    [0, 165, 256],
  );
});

void test('rpcOpeningFunds reads a whole-number balance and rent exemption from the RPC it is given', async (t) => {
  const url = await rpcUrl(t, (method) =>
    method === 'getBalance' ? { context: { slot: 1 }, value: 1_000 } : 2_000,
  );
  const funds = rpcOpeningFunds(rateLimitedSolanaRpc(url));
  assert.equal(await funds.balance(FEE_PAYER_ADDRESS, signal()), 1_000n);
  assert.equal(await funds.rentExemption(256, signal()), 2_000n);
});

void test('an RPC answer whose balance or rent is not a non-negative integer is unavailable, never a pass', async (t) => {
  let balance: unknown;
  let rent: unknown = 1_000;
  const url = await rpcUrl(t, (method) =>
    method === 'getBalance' ? { context: { slot: 1 }, value: balance } : rent,
  );
  const funds = rpcOpeningFunds(rateLimitedSolanaRpc(url));
  balance = undefined;
  await assert.rejects(funds.balance(FEE_PAYER_ADDRESS, signal()), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  balance = 'many';
  await assert.rejects(funds.balance(FEE_PAYER_ADDRESS, signal()), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  rent = '1000';
  await assert.rejects(funds.rentExemption(256, signal()), {
    code: SESSION_CODES.UNAVAILABLE,
  });
});

void test('a seller whose opening funds check refuses the opening sends no deposit', async (t) => {
  const rig = await sessionRig({
    openingFunds: async () => sessionFail(SESSION_CODES.FEE_PAYER_RENT),
  });
  t.after(rig.dispose);
  await assert.rejects(rig.open(), { code: SESSION_CODES.FEE_PAYER_RENT });
  assert.deepEqual(rig.calls, []);
});

void test('a seller whose fee payer covers the opening settles it as before', async (t) => {
  const rig = await sessionRig({
    openingFunds: async () => undefined,
  });
  t.after(rig.dispose);
  await rig.open();
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('a stored opening whose earlier deposit may still land is not settled again and is not refused as never sent', async (t) => {
  let short = false;
  const rig = await sessionRig({
    openingFunds: async () => {
      if (short) sessionFail(SESSION_CODES.FEE_PAYER_RENT);
    },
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
  short = true;
  await assert.rejects(rig.seller().open(payload), {
    code: SESSION_CODES.UNAVAILABLE,
  });
  assert.equal(deposits, 1);
});

void test('a refused opening leaves an empty released preparation, so it holds no slot', async (t) => {
  const rig = await sessionRig({
    openingFunds: async () => sessionFail(SESSION_CODES.FEE_PAYER_RENT),
  });
  t.after(rig.dispose);
  await assert.rejects(rig.open(), { code: SESSION_CODES.FEE_PAYER_RENT });
  assert.equal(
    (await inspectBatchSession(rig.sellerOptions.paths))?.released,
    true,
  );
});

void test('a seller checks its opening funds while it looks for the deposit on chain, not after', async (t) => {
  let fundsStarted = (): void => undefined;
  const started = new Promise<void>((resolve) => {
    fundsStarted = resolve;
  });
  const rig = await sessionRig({
    openingFunds: async () => {
      fundsStarted();
    },
  });
  t.after(rig.dispose);
  rig.sellerOptions.observeOpening = async () => {
    await started;
    return false;
  };
  rig.sellerOptions.operationMs = 500;
  rig.sellerOptions.openingConfirmMs = 0;
  await rig.restart();
  await rig.open();
  assert.deepEqual(rig.calls, ['deposit']);
});

void test('a deposit already on chain is accepted even when the fee payer could not cover a new one', async (t) => {
  const rig = await sessionRig({
    openingFunds: async () => sessionFail(SESSION_CODES.FEE_PAYER_RENT),
  });
  t.after(rig.dispose);
  rig.sellerOptions.observeOpening = async () => true;
  await rig.restart();
  await rig.open();
  assert.deepEqual(rig.calls, []);
});
