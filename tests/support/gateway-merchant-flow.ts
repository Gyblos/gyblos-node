import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { record } from '@gyblos/gateway/contract';
import {
  createMerchantOperator,
  merchantHandler,
} from '@gyblos/gateway/merchant';
import { createMerchantEngine } from '@gyblos/gateway/merchant-engine';
import { openMerchantJournal } from '@gyblos/gateway/merchant-journal';
import {
  MERCHANT_PATHS,
  merchantClient,
  merchantServer,
} from '@gyblos/gateway/merchant-transport';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { sampleChat } from './gateway';
import {
  managedRig,
  pair,
  type MerchantChannel,
} from './gateway-merchant-runtime';
import { within } from './test-deadline';

export const offer = {
  model: sampleChat.model,
  inputAtomicPerMtok: '60000',
  outputAtomicPerMtok: '600000',
  maxInputTokens: 4096,
  maxOutputTokens: 1024,
  capacity: 200,
  maxBatchAtomic: '1000000',
};
export const merchantInput = (
  seller: string,
  stream = false,
  requestId = randomUUID(),
) => ({
  requestId,
  seller,
  chat: { ...sampleChat, stream, max_tokens: 1024 },
  prices: { inputAtomicPerMtok: '62400', outputAtomicPerMtok: '624000' },
  maxAtomic: '895',
});

export function completion(id: string, stream: boolean, cached?: number) {
  const usage = {
    prompt_tokens: 25,
    completion_tokens: 128,
    total_tokens: 153,
    ...(cached !== undefined && {
      prompt_tokens_details: { cached_tokens: cached, private: 'cache-canary' },
    }),
  };
  const data = (value: unknown) => 'data: ' + JSON.stringify(value) + '\n\n';
  const text = 'token-' + id;
  if (stream)
    return new Response(
      data({ choices: [{ delta: { content: text }, finish_reason: null }] }) +
        data({ choices: [{ delta: {}, finish_reason: 'stop' }] }) +
        data({ choices: [], usage }) +
        'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  return Response.json({
    choices: [
      { message: { content: text, role: 'assistant' }, finish_reason: 'stop' },
    ],
    usage,
  });
}
export interface MerchantFlowOptions {
  send?: (request: Request) => Promise<Response>;
  actualHttp?: boolean;
  capacity?: number;
  inputAtomicPerMtok?: string;
  maxBatchAtomic?: string;
  upstreamModel?: string;
}

export async function merchantFlow(
  t: TestContext,
  opts: MerchantFlowOptions = {},
) {
  const cleanup = new AsyncDisposableStack();
  t.after(() => cleanup.disposeAsync());
  const rig = await managedRig();
  cleanup.defer(() => rm(rig.root, { recursive: true, force: true }));
  await rig.dispose();
  return merchantOnChannel(cleanup, rig, opts);
}

export async function merchantOnChannel<R extends MerchantChannel>(
  cleanup: AsyncDisposableStack,
  rig: R,
  opts: MerchantFlowOptions,
) {
  const root = await mkdtemp(join(tmpdir(), 'gyb-flow-'));
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const settings = {
    buyerNodeId: rig.terms.buyerNodeId,
    sellerNodeId: rig.terms.sellerNodeId,
  };
  const token = randomBytes(32).toString('hex');
  const terms = {
    ...offer,
    capacity: opts.capacity ?? offer.capacity,
    inputAtomicPerMtok: opts.inputAtomicPerMtok ?? offer.inputAtomicPerMtok,
    maxBatchAtomic: opts.maxBatchAtomic ?? offer.maxBatchAtomic,
  };
  const calls: string[] = [];
  const paths: string[] = [];
  const behavior = {
    lostReserve: false,
    dropReserve: false,
    lostInvoice: false,
    lostAck: false,
    loseAnswer: false,
  };
  const engine = createMerchantEngine(
    {
      endpoint: 'http://127.0.0.1:15930/v1/chat/completions',
      model: terms.model,
      upstreamModel: opts.upstreamModel ?? 'engine-name',
      maxConcurrentRequests: terms.capacity,
    },
    async (req) => {
      const id = req.headers.get('x-request-id');
      assert.ok(id);
      calls.push(id);
      if (opts.send) return opts.send(req);
      const input: unknown = await req.json();
      assert.ok(record(input));
      assert.equal(input.model, 'engine-name');
      return completion(id, input.stream === true);
    },
  );
  async function start() {
    await using setup = new AsyncDisposableStack();
    const runtime = await pair(rig);
    setup.defer(() => runtime.dispose());
    const buyer = openMerchantJournal({
      ...settings,
      path: join(root, 'buyer.sqlite'),
      role: P2P_ROLES.BUYER,
    });
    setup.defer(() => buyer.close());
    const seller = openMerchantJournal({
      ...settings,
      path: join(root, 'seller.sqlite'),
      role: P2P_ROLES.SELLER,
    });
    setup.defer(() => seller.close());
    const handler = merchantHandler({
      runtime: runtime.seller,
      journal: seller,
      offer: terms,
      engine,
    });
    setup.defer(() => handler.drain());
    let unacceptedSockets = 0;
    const waiting: (() => void)[] = [];
    function receive(request: Request) {
      const next = waiting.shift();
      if (next) next();
      else unacceptedSockets--;
      return handler(request);
    }
    const server = opts.actualHttp
      ? await merchantServer({ port: 0, token }, receive)
      : undefined;
    if (server) setup.defer(() => server.close());
    const client = merchantClient(
      { origin: 'https://seller.example.test', token },
      async (resource, init) => {
        const request = new Request(resource, init);
        const path = new URL(request.url).pathname;
        paths.push(path);
        if (path === MERCHANT_PATHS.RESERVE && behavior.dropReserve)
          throw Error('test disconnect');
        if (server) {
          if (unacceptedSockets < 64) unacceptedSockets++;
          else
            await within(
              new Promise<void>((resume) => waiting.push(resume)),
              15_000,
            );
        }
        const res = server
          ? await fetch('http://127.0.0.1:' + server.port + path, {
              method: 'POST',
              body: await request.arrayBuffer(),
              headers: request.headers,
              signal: request.signal,
            })
          : await handler(request);
        if (
          (path === MERCHANT_PATHS.RESERVE && behavior.lostReserve) ||
          (path === MERCHANT_PATHS.FINISH && behavior.lostInvoice) ||
          (path === MERCHANT_PATHS.APPROVE && behavior.lostAck) ||
          (path === MERCHANT_PATHS.EXECUTE && behavior.loseAnswer)
        ) {
          await res.body?.cancel();
          throw Error('test disconnect');
        }
        return res;
      },
    );
    const operator = createMerchantOperator({
      runtime: runtime.buyer,
      journal: buyer,
      offer: terms,
      client,
    });
    setup.defer(() => operator.drain());
    const service = setup.move();
    return {
      operator,
      buyer,
      seller,
      runtime,
      client,
      stop: () => service.disposeAsync(),
    };
  }
  let current = await start();
  cleanup.defer(() => current.stop());
  return {
    calls,
    paths,
    behavior,
    rig,
    terms,
    settings,
    service: () => current,
    async restart() {
      await current.stop();
      current = await start();
    },
    run(input: unknown, signal = new AbortController().signal) {
      return current.operator.run('chat', input, signal);
    },
    input: (stream = false) => merchantInput(settings.sellerNodeId, stream),
  };
}
