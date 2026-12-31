import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { TestContext } from 'node:test';

import { TRANSPORT_LIMITS } from '@gyblos/config';
import { createBuyerBatchSession } from '@gyblos/node/batch-buyer';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { recountedMeter } from '@gyblos/node/free-meter';
import { sellerLimits } from '@gyblos/node/node-config-limits';
import type {
  BuyerReceiptEvidence,
  PaidSellerReceiptOptions,
} from '@gyblos/node/receipts';
import { startSellerSessions } from '@gyblos/node/seller-sessions';
import { serveSellerTransport } from '@gyblos/node/seller-transport';
import { inspectBatchSession } from '@gyblos/payments-upto/batch-session';
import { BATCH_CHANNEL, BATCH_METHODS } from '@gyblos/protocol/batch-channel';
import type { Engine } from '@gyblos/protocol/engine';
import { SESSION_BLOCKS } from '@gyblos/protocol/session-blocks';
import type { DiagnosticRecord } from '@gyblos/runtime/diagnostics';

import { batchOfferFixture } from '../support/batch-iroh-offer';
import { endpoint } from '../support/native-fixture';
import { modelId, tokenizer } from './channel-qwen-engine';
import { validatorChannel } from './channel-validator';

export async function qwenChannel(
  t: TestContext,
  engine: Engine,
  width: number,
  settings: {
    blockTargetTokens?: number;
    wholeResponse?: boolean;
    timeoutMs?: number;
    requestsPerMinute?: number;
    observeFailures?: boolean;
    receipts?: PaidSellerReceiptOptions;
    receipt?: (input: BuyerReceiptEvidence) => void;
    identities?: { caller: number[]; seller: number[] };
  },
) {
  const window = width > 1;
  const meter = await tokenizer();
  const sellerMeter = await tokenizer();
  const alpns = window
    ? [SESSION_BLOCKS.windowAlpn]
    : [SESSION_BLOCKS.alpn, BATCH_CHANNEL.alpn];
  const transport = new AsyncDisposableStack();
  const closeTransport = () => transport.disposeAsync();
  t.after(closeTransport);
  const seller = await endpoint(settings.identities?.seller, alpns);
  let stop = () => seller.close();
  transport.defer(() => stop());
  const caller = await endpoint(settings.identities?.caller, alpns);
  transport.defer(() => caller.close());
  const f = await validatorChannel(
    t,
    caller.id().toString(),
    seller.id().toString(),
    !settings.wholeResponse,
    width,
    { timeoutMs: settings.timeoutMs },
  );
  const offers = await batchOfferFixture(f.terms, f.owner, Date.now);
  assert.equal(offers.base.selection.modelId, modelId);
  assert.ok(engine.supportsTools?.());
  const model = await engine.describe();
  const capabilities = engine.capabilities();
  const readiness = offers.live.readiness;
  let ready = readiness();
  offers.live.readiness = () => ready;
  offers.live.model = model;
  offers.live.capabilities = capabilities;
  offers.live.meter = recountedMeter(sellerMeter);
  offers.live.engine.supportsTools = engine.supportsTools;
  offers.generate((input) => engine.generate(input));
  const receipts = settings.receipts;
  const options = {
    ...(receipts && { receipts: () => receipts }),
    offers: () => [offers.live],
    now: Date.now,
    blockTargetTokens: settings.blockTargetTokens,
  };
  const execution = new AsyncLocalStorage<string>();
  const failures = new Map<string, DiagnosticRecord[]>();
  const host = settings.observeFailures
    ? await startSellerSessions({
        ...options,
        diagnostics(record) {
          const id = execution.getStore();
          if (!id || record.operation !== BATCH_METHODS.EXECUTE) return;
          const records = failures.get(id) ?? [];
          records.push(record);
          failures.set(id, records);
        },
        blockWindow: width,
        buyerNodeId: f.terms.buyerNodeId,
        nodeId: f.terms.sellerNodeId,
        owner: f.terms.owner,
        description: f.terms,
        backend: {
          inspect: () => inspectBatchSession(f.sellerOptions.paths),
          create: async () => f.seller(),
        },
      })
    : undefined;
  if (host) transport.defer(() => host.close());
  const service =
    host?.service ??
    createSellerBatchSession({
      ...options,
      session: f.seller(),
      terms: f.terms,
    });
  const server = serveSellerTransport(
    seller,
    {
      free: undefined,
      batchSessions: {
        ...service,
        blockWindow: f.seller().blockWindow,
        exchange: (request, ...args) =>
          host && request.method === BATCH_METHODS.EXECUTE
            ? execution.run(request.params.requestId, () =>
                service.exchange(request, ...args),
              )
            : service.exchange(request, ...args),
      },
    },
    {
      relayOnly: false,
      limits: settings.requestsPerMinute
        ? sellerLimits({
            maxConcurrentRequests: width,
            requestsPerMinute: settings.requestsPerMinute,
          })
        : {
            transport: TRANSPORT_LIMITS,
            maxConcurrentRequests: width,
            maxFreeBuyers: 1,
          },
    },
  );
  stop = () => server.close();
  const quote = (id: number, maxTokens: number) =>
    offers.quote(id, {
      model,
      capabilities,
      maxTokens,
      maxAtomic: width > 32 ? '1200' : '20000',
      ...(window && { blockWindow: width }),
    });
  const buyer = createBuyerBatchSession({
    endpoint: caller,
    destination: seller.addr(),
    terms: f.terms,
    buyer: f.buyer,
    receipt: settings.receipt,
    meter,
    now: Date.now,
    unresolved: async () => false,
    verify: async () => {},
    observe: f.observe,
    openingQuote: await quote(0, 8),
  });
  t.after(async () => {
    await buyer.disconnect();
    await buyer.settled();
  });
  return {
    service,
    failures,
    execution,
    buyer,
    closeTransport,
    meter,
    quote,
    f,
    offers,
    capabilities,
    model,
    refresh: () => {
      ready = readiness();
    },
  };
}
