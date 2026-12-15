import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { LOCALHOST } from '@gyblos/config';

const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111';
const SET_COMPUTE_UNIT_PRICE = 3;
const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export const DEVNET_E2E = {
  deposit: 10_000n,
  charge: 728n,
  maxAtomic: '9000',
  renewalBudget: '50000',
  sellerLamports: 50_000_000n,
  buyerLamports: 10_000_000n,
  buyerTokens: 50_000n,
  fundingMs: 3_600_000,
  fundingPollMs: 10_000,
  withdrawPollMs: 30_000,
  withdrawMs: 1_800_000,
  expiredCheckMs: '15000',
  prefixChars: 8,
  stderrTail: 600,
  upstreamBytes: 4_194_304,
  logLimit: '50',
} as const;

export function redact(signature: string) {
  return `${signature.slice(0, 6)}…${signature.slice(-4)}`;
}

function base58(text: string) {
  let value = 0n;
  for (const character of text) {
    const digit = BASE58.indexOf(character);
    assert.ok(digit >= 0);
    value = value * 58n + BigInt(digit);
  }
  const bytes: number[] = [];
  while (value > 0n) {
    bytes.unshift(Number(value % 256n));
    value /= 256n;
  }
  for (const character of text) {
    if (character !== '1') break;
    bytes.unshift(0);
  }
  return Uint8Array.from(bytes);
}

export async function devnetProxy(upstream: string) {
  const sent: { step: string; signature: string }[] = [];
  const errors: { step: string; method: string; code: unknown }[] = [];
  let step = 'setup';
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of incoming as AsyncIterable<Buffer>) {
        size += part.length;
        if (size > DEVNET_E2E.upstreamBytes) {
          outgoing.writeHead(413).end();
          return;
        }
        parts.push(part);
      }
      const body = Buffer.concat(parts).toString('utf8');
      const response = await fetch(upstream, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      const text = await response.text();
      const calls: unknown = JSON.parse(body);
      const answers: unknown = JSON.parse(text);
      const pairs = Array.isArray(calls)
        ? calls.map((call, at) => [call, (answers as unknown[])[at]] as const)
        : [[calls, answers] as const];
      for (const [call, answer] of pairs) {
        const method =
          typeof call === 'object' && call !== null && 'method' in call
            ? String(call.method)
            : '';
        if (typeof answer !== 'object' || answer === null) continue;
        if ('error' in answer) {
          const failure = answer.error;
          errors.push({
            step,
            method,
            code:
              typeof failure === 'object' &&
              failure !== null &&
              'code' in failure
                ? failure.code
                : undefined,
          });
        } else if (
          method === 'sendTransaction' &&
          'result' in answer &&
          typeof answer.result === 'string'
        )
          sent.push({ step, signature: answer.result });
      }
      outgoing
        .writeHead(response.status, { 'content-type': 'application/json' })
        .end(text);
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(502);
      outgoing.end();
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, LOCALHOST, () => resolve()),
  );
  const location = server.address();
  assert.ok(location && typeof location !== 'string');
  const rpc = async (method: string, params: unknown[]): Promise<unknown> => {
    const response = await fetch(upstream, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    const answer: unknown = await response.json();
    assert.ok(typeof answer === 'object' && answer !== null);
    assert.ok('result' in answer, `${method} failed`);
    return answer.result;
  };
  return {
    url: `http://${LOCALHOST}:${location.port}`,
    sent: () => [...sent],
    errors: () => [...errors],
    mark: (next: string) => (step = next),
    async lamports(owner: string) {
      const result = (await rpc('getBalance', [owner])) as { value: number };
      return BigInt(result.value);
    },
    async tokens(owner: string, mint: string) {
      const result = (await rpc('getTokenAccountsByOwner', [
        owner,
        { mint },
        { encoding: 'jsonParsed' },
      ])) as {
        value: {
          account: {
            data: { parsed: { info: { tokenAmount: { amount: string } } } };
          };
        }[];
      };
      return result.value.reduce(
        (sum, entry) =>
          sum + BigInt(entry.account.data.parsed.info.tokenAmount.amount),
        0n,
      );
    },
    async transaction(signature: string) {
      const result = (await rpc('getTransaction', [
        signature,
        {
          encoding: 'json',
          maxSupportedTransactionVersion: 1,
          commitment: 'confirmed',
        },
      ])) as {
        version: unknown;
        meta: { err: unknown; fee: number };
        transaction: {
          message: {
            accountKeys: string[];
            instructions: { programIdIndex: number; data: string }[];
            transactionConfig?: { priorityFee?: number };
          };
        };
      } | null;
      if (!result) return { signature: redact(signature), found: false };
      const { message } = result.transaction;
      let computeUnitPrice: string | undefined;
      for (const instruction of message.instructions) {
        if (message.accountKeys[instruction.programIdIndex] !== COMPUTE_BUDGET)
          continue;
        const data = base58(instruction.data);
        if (data[0] === SET_COMPUTE_UNIT_PRICE)
          computeUnitPrice = String(
            new DataView(data.buffer, 1, 8).getBigUint64(0, true),
          );
      }
      return {
        signature: redact(signature),
        version: result.version,
        computeUnitPrice,
        priorityFee: message.transactionConfig?.priorityFee,
        fee: result.meta.fee,
        failed: result.meta.err !== null,
      };
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
export type DevnetChain = Awaited<ReturnType<typeof devnetProxy>>;
