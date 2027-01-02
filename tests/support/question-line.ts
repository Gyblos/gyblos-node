import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { request as httpRequest } from 'node:http';
import test, { type TestContext } from 'node:test';

import { busyWait } from '@gyblos/buyer/busy-wait';
import { FreeSelectionFailure } from '@gyblos/buyer/free-execution';
import { startFreeBuyerHttp } from '@gyblos/buyer/free-http';
import { listingRenewal } from '@gyblos/buyer/listing-renewal';
import type { RoutedModel } from '@gyblos/buyer/model-routes';
import { classifyPaidError } from '@gyblos/buyer/session-errors';
import { BUYER_LIMITS, DEVNET, DEVNET_USDC, ROUTES } from '@gyblos/config';
import { parseBuyerRoutingPolicy } from '@gyblos/core/buyer-routing';
import { createBuyerApiKeys } from '@gyblos/node/buyer-api-keys';
import { BUYER_API } from '@gyblos/protocol/buyer-api';
import { BUYER_KEY_CHARGE } from '@gyblos/protocol/buyer-api-keys';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';

import { batchDeferred } from './batch-deferred';
import { OPERATOR_TOKEN } from './buyer-http-auth';

export const ANSWER_MS = 1000;
const MODEL = 'synthetic';
const KEY_LIMIT = '100';
const CHARGE = '1';
const scope = {
  network: DEVNET,
  mint: DEVNET_USDC,
  payer: '11111111111111111111111111111111',
};

export const realTimeout = setTimeout;
export const abandoned = (signal: AbortSignal) =>
  new Promise<never>((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(new Error('left'))),
  );

export const reserve = (name: string, maxAtomic: string) => ({
  maxAtomic,
  requestId: name,
  requestDigest: 'a'.repeat(64),
  sellerNodeId: 'b'.repeat(64),
});
export type Work = (
  signal: AbortSignal,
  model: RoutedModel | undefined,
) => Promise<void>;

export async function line(
  t: TestContext,
  keyCount = 1,
  requestMs = 60_000,
  windowSize?: () => number,
) {
  const keys = await createBuyerApiKeys({
    scope,
    files: { read: async () => undefined, write: async () => {} },
  });
  const secrets: string[] = [];
  for (let index = 0; index < keyCount; index++)
    secrets.push((await keys.create(`key ${index}`, KEY_LIMIT)).secret);
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const work = new Map<string, Work>();
  const price = new Map<string, string>();
  let running = 0;
  let most = 0;
  const host = await startFreeBuyerHttp(
    async (input, signal, _delta, model, permission) => {
      const name = input.messages[0]!.content;
      const maxAtomic = price.get(name) ?? '0';
      await permission?.reserve(reserve(name, maxAtomic));
      started.push(name);
      most = Math.max(most, ++running);
      const done = batchDeferred<void>();
      finish.set(name, () => done.resolve());
      try {
        await (work.get(name)?.(signal, model) ??
          Promise.race([done.promise, abandoned(signal)]));
      } finally {
        running--;
      }
      if (maxAtomic !== '0')
        await permission?.complete(CHARGE, BUYER_KEY_CHARGE.APPROVED);
      return {
        text: name,
        usage: { inputTokens: 1, outputTokens: 1 },
        finishReason: ENGINE_DONE_REASONS.STOP,
      };
    },
    {
      selection: { modelId: MODEL, variant: null, quantization: null },
      maxTokens: 10,
      windowSize,
    },
    {
      port: 0,
      requestMs,
      token: OPERATOR_TOKEN,
      apiKeys: keys,
      classify: classifyPaidError,
    },
  );
  t.after(() => host.close());
  let received = 0;
  const arrival = () => void received++;
  const arrivals = channel('http.server.request.start');
  arrivals.subscribe(arrival);
  t.after(() => arrivals.unsubscribe(arrival));
  const settle = () => new Promise<void>((resolve) => realTimeout(resolve, 15));
  function ask(name: string, key = secrets[0]!) {
    const answer = batchDeferred<{ status: number; body: string }>();
    const call = httpRequest(new URL(ROUTES.inference, host.url), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${key}`,
      },
    });
    const seen = { status: 0 };
    call.on('response', (response) => {
      seen.status = response.statusCode ?? 0;
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => answer.resolve({ status: seen.status, body }));
    });
    call.on('error', () => answer.resolve({ status: 0, body: '' }));
    call.end(
      JSON.stringify({
        model: MODEL,
        messages: [{ role: FREE_CHAT_ROLES.USER, content: name }],
      }),
    );
    return { answer: answer.promise, call, seen };
  }
  async function askInOrder(names: string[], key?: string) {
    const asked = [];
    for (const name of names) {
      const before = received;
      asked.push(ask(name, key));
      while (received === before) await settle();
      await settle();
    }
    return asked;
  }
  const pass = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settle();
  };
  const end = async (name: string) => {
    finish.get(name)?.();
    await settle();
  };
  return {
    ask,
    askInOrder,
    end,
    keys,
    most: () => most,
    pass,
    price,
    secrets,
    settle,
    started,
    work,
  };
}
export function timedLine(t: TestContext, requestMs = ANSWER_MS) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now());
  return line(t, 1, requestMs);
}
export const names = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);
