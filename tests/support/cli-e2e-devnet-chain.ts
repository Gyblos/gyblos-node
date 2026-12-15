import assert from 'node:assert/strict';
import { createServer } from 'node:http';

import { address, signature as asSignature } from '@solana/kit';

import { HTTP_STATUS, LOCALHOST } from '@gyblos/config';
import { BATCH_SESSION_DEFAULTS } from '@gyblos/config/batch-session';
import { rateLimitedSolanaRpc } from '@gyblos/payments-upto/rpc-rate-limit';

import { wirePricing } from './wire-pricing';

const STEP_MARGIN_MS = 60_000;

export const DEVNET_E2E = {
  deposit: 10_000n,
  charge: 728n,
  maxAtomic: '9000',
  renewalBudget: '50000',
  priceCeilings: {
    inputAtomicPerMtok: '200000000',
    outputAtomicPerMtok: '400000000',
  },
  sellerLamports: 50_000_000n,
  buyerLamports: 10_000_000n,
  buyerTokens: 50_000n,
  fundingMs: 3_600_000,
  fundingPollMs: 10_000,
  withdrawPollMs: 30_000,
  withdrawMs: 1_800_000,
  stepMs:
    BATCH_SESSION_DEFAULTS.openMs +
    BATCH_SESSION_DEFAULTS.closeMs +
    STEP_MARGIN_MS,
  expiredCheckMs: '15000',
  prefixChars: 8,
  failureChars: 600,
  upstreamBytes: 4_194_304,
  logLimit: '50',
} as const;

export function redact(value: string) {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

export function redactText(text: string) {
  return text
    .replace(/[1-9A-HJ-NP-Za-km-z]{64,90}/g, redact)
    .replace(/https?:\/\/[^\s"'`]+/g, '<url>')
    .slice(0, DEVNET_E2E.failureChars);
}

function record(
  call: unknown,
  answer: unknown,
  step: string,
  sent: { step: string; signature: string }[],
  errors: { step: string; method: string; code: unknown }[],
) {
  if (typeof call !== 'object' || call === null || !('method' in call)) return;
  if (typeof answer !== 'object' || answer === null) return;
  const method = String(call.method);
  if ('error' in answer) {
    const failure = answer.error;
    errors.push({
      step,
      method,
      code:
        typeof failure === 'object' && failure !== null && 'code' in failure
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

function recordAll(
  body: string,
  text: string,
  step: string,
  sent: { step: string; signature: string }[],
  errors: { step: string; method: string; code: unknown }[],
) {
  const calls: unknown = JSON.parse(body);
  const answers: unknown = JSON.parse(text);
  const callList: unknown[] = Array.isArray(calls) ? calls : [calls];
  const answerList: unknown[] = Array.isArray(answers) ? answers : [answers];
  for (const call of callList) {
    const id =
      typeof call === 'object' && call !== null && 'id' in call
        ? call.id
        : undefined;
    const answer = answerList.find(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        'id' in entry &&
        entry.id === id,
    );
    record(call, answer, step, sent, errors);
  }
}

export async function devnetProxy(upstream: string) {
  const sent: { step: string; signature: string }[] = [];
  const errors: { step: string; method: string; code: unknown }[] = [];
  const rpc = rateLimitedSolanaRpc(upstream);
  let step = 'setup';
  const server = createServer((incoming, outgoing) => {
    void (async () => {
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of incoming as AsyncIterable<Buffer>) {
        size += part.length;
        if (size > DEVNET_E2E.upstreamBytes) {
          outgoing.writeHead(HTTP_STATUS.payloadTooLarge).end();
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
      const retryAfter = response.headers.get('retry-after');
      outgoing
        .writeHead(response.status, {
          'content-type':
            response.headers.get('content-type') ?? 'application/json',
          ...(retryAfter !== null && { 'retry-after': retryAfter }),
        })
        .end(text);
      if (response.ok) {
        try {
          recordAll(body, text, step, sent, errors);
        } catch {
          errors.push({ step, method: 'unparsed', code: undefined });
        }
      } else errors.push({ step, method: 'http', code: response.status });
    })().catch(() => {
      if (!outgoing.headersSent) outgoing.writeHead(HTTP_STATUS.badGateway);
      outgoing.end();
    });
  });
  await new Promise<void>((resolve) =>
    server.listen(0, LOCALHOST, () => resolve()),
  );
  const location = server.address();
  assert.ok(location && typeof location !== 'string');
  return {
    url: `http://${LOCALHOST}:${location.port}`,
    sent: () => [...sent],
    errors: () => [...errors],
    mark: (next: string) => (step = next),
    async lamports(owner: string) {
      const { value } = await rpc.getBalance(address(owner)).send();
      return BigInt(value);
    },
    async tokens(owner: string, mint: string) {
      const { value } = await rpc
        .getTokenAccountsByOwner(
          address(owner),
          { mint: address(mint) },
          { encoding: 'jsonParsed' },
        )
        .send();
      return value.reduce(
        (sum, entry) =>
          sum + BigInt(entry.account.data.parsed.info.tokenAmount.amount),
        0n,
      );
    },
    async transaction(signature: string) {
      const result = await rpc
        .getTransaction(asSignature(signature), {
          encoding: 'base64',
          maxSupportedTransactionVersion: 0,
          commitment: 'confirmed',
        })
        .send();
      if (!result) return { signature: redact(signature), found: false };
      const pricing = wirePricing(result.transaction[0]);
      return {
        signature: redact(signature),
        version: pricing.version,
        computeUnitPrices: pricing.prices.map(String),
        fee: String(result.meta?.fee),
        failed: result.meta?.err !== null,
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
