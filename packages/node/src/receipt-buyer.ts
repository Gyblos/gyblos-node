// Exchanges content-free buyer evidence after execution; metadata retries never run selection or inference.
import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

import {
  buildFreeBuyerReceipt,
  buildPaidBuyerReceipt,
  createFreeBuyerReceipt,
  createPaidBuyerReceipt,
  type PaidReceiptPayment,
  type ReceiptExecutionContext,
} from '@gyblos/core/receipts';
import { canonicalJson } from '@gyblos/protocol';
import {
  CONTROL_LIMITS,
  RECEIPT_CHANNEL,
  RECEIPT_CHANNEL_CODES,
  RECEIPT_CHANNEL_METHODS,
  type ControlMeteringMode,
} from '@gyblos/protocol/constants';
import type {
  BuyerEndpoint as Endpoint,
  PeerAddress as EndpointAddr,
} from '@gyblos/protocol/peer';
import {
  confirmedReceipt,
  type BuyerReceiptV1,
} from '@gyblos/protocol/receipt';
import {
  ReceiptChannelError,
  type ReceiptChannelRequest,
  type ReceiptEnvelope,
} from '@gyblos/protocol/receipt-channel';
import type { BuyerReceiptV2 } from '@gyblos/protocol/receipt-v2';
import { RECEIPT_V3, type BuyerReceiptV3 } from '@gyblos/protocol/receipt-v3';
import type { Signer } from '@gyblos/protocol/signing';
import {
  createReceiptTransport,
  type ReceiptClientOptions,
} from '@gyblos/transport-iroh/receipt-client';

import { RECEIPT_WORK } from './constants';
import { receiptSignal } from './receipt-file';
import type { ReceiptRuntimeStore } from './receipt-store';
import { createReceiptWork, receiptHealth } from './receipt-work';

export interface BuyerReceiptEvidence {
  context: ReceiptExecutionContext;
  observed: BuyerReceiptV1['observed'];
  payment?: PaidReceiptPayment;
  cachedInputTokens?: number;
  // The paid quote's metering, bound into the buyer's half.
  metering?: ControlMeteringMode;
}
// Paid evidence always names its quote's metering.
export type PaidBuyerReceiptEvidence = BuyerReceiptEvidence &
  Required<Pick<BuyerReceiptEvidence, 'payment' | 'metering'>>;
async function receiptQuery(
  client: ReturnType<typeof createReceiptTransport<EndpointAddr>>,
  request: ReceiptChannelRequest,
  signal: AbortSignal,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await client.exchange(request, signal);
    } catch (error) {
      if (
        signal.aborted ||
        attempt + 1 >= RECEIPT_WORK.attempts ||
        !(error instanceof ReceiptChannelError) ||
        ![
          RECEIPT_CHANNEL_CODES.NOT_FOUND,
          RECEIPT_CHANNEL_CODES.BUSY,
          RECEIPT_CHANNEL_CODES.INTERNAL,
        ].some((code) => code === error.code)
      )
        throw error;
      await delay(RECEIPT_WORK.retryMs, undefined, { signal });
    }
  }
}
async function buyerPair(
  found: ReceiptEnvelope,
  evidence: BuyerReceiptEvidence,
  store: ReceiptRuntimeStore,
  signer: Signer,
  signal: AbortSignal,
): Promise<ReceiptEnvelope> {
  const input = { seller: found.seller, ...evidence };
  const expected = evidence.payment
    ? await buildPaidBuyerReceipt(input)
    : await buildFreeBuyerReceipt(input);
  receiptSignal(signal);
  const context = evidence.context;
  const local = await store.load(
    {
      executionRequestId: context.requestId,
      requestDigest: context.requestDigest,
      sellerNodeId: context.sellerNodeId,
      buyerNodeId: context.buyerNodeId,
    },
    signal,
  );
  const held = found.buyer ? found : local?.buyer ? local : undefined;
  const buyer = held?.buyer;
  if (held && buyer) {
    if (
      canonicalJson(held.seller) !== canonicalJson(found.seller) ||
      buyer.record.observed.outputBytes !== evidence.observed.outputBytes ||
      (evidence.payment && !matchesPaidBuyer(expected, buyer.record))
    )
      throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.CONFLICT);
    return held;
  }
  return evidence.payment
    ? createPaidBuyerReceipt(input, signer)
    : createFreeBuyerReceipt(input, signer);
}
async function confirmedPair(
  receipt: ReceiptEnvelope,
  store: ReceiptRuntimeStore,
  signal: AbortSignal,
) {
  const pair = confirmedReceipt(receipt);
  if (!pair) throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.INTERNAL);
  receiptSignal(signal);
  await store.put(pair, signal);
  return pair;
}
function matchesPaidBuyer(
  expected: BuyerReceiptV1 | BuyerReceiptV2 | BuyerReceiptV3,
  actual: BuyerReceiptV1 | BuyerReceiptV2 | BuyerReceiptV3,
) {
  return (
    canonicalJson({
      ...actual,
      observed: {
        ...actual.observed,
        firstTokenMs: expected.observed.firstTokenMs,
        totalMs: expected.observed.totalMs,
      },
    }) === canonicalJson(expected)
  );
}
function receiptLookup(evidence: BuyerReceiptEvidence) {
  return {
    executionRequestId: evidence.context.requestId,
    requestDigest: evidence.context.requestDigest,
    ...(evidence.payment &&
      'gaps' in evidence.payment.channel && {
        acceptVersion: RECEIPT_V3.version,
      }),
  };
}

export function createBuyerReceiptRuntime(options: {
  endpoint: Endpoint;
  store: ReceiptRuntimeStore;
  signer: Signer;
  transport?: ReceiptClientOptions;
  // Receipts that may be exchanged at once: one per request the buyer runs side by side.
  slots?: number;
}) {
  const work = createReceiptWork(RECEIPT_WORK.buyerMs, options.slots);
  return {
    exchange(
      remote: EndpointAddr,
      input: BuyerReceiptEvidence,
      external?: AbortSignal,
    ) {
      const evidence = structuredClone(input);
      void work
        .run(async (signal) => {
          const client = createReceiptTransport(
            options.endpoint,
            remote,
            evidence.context.sellerNodeId,
            options.transport,
          );
          const cancel = () => {
            void client.close().catch(() => {});
          };
          signal.addEventListener('abort', cancel, { once: true });
          if (signal.aborted) cancel();
          const requestId = () =>
            randomBytes(CONTROL_LIMITS.requestIdBytes).toString('hex');
          try {
            const response = await receiptQuery(
              client,
              {
                version: RECEIPT_CHANNEL.version,
                requestId: requestId(),
                method: RECEIPT_CHANNEL_METHODS.GET,
                params: receiptLookup(evidence),
              },
              signal,
            );
            if (!response.result)
              throw new ReceiptChannelError(RECEIPT_CHANNEL_CODES.INTERNAL);
            const receipt = await confirmedPair(
              await buyerPair(
                response.result.receipt,
                evidence,
                options.store,
                options.signer,
                signal,
              ),
              options.store,
              signal,
            );
            await receiptQuery(
              client,
              {
                version: RECEIPT_CHANNEL.version,
                requestId: requestId(),
                method: RECEIPT_CHANNEL_METHODS.CONFIRM,
                params: { receipt },
              },
              signal,
            );
          } finally {
            signal.removeEventListener('abort', cancel);
            await client.close();
            await client.settled();
          }
        }, external)
        .catch(() => {});
    },
    health: receiptHealth(work.health, options.store.currentUploadHealth),
    close: work.close,
    settled: work.settled,
  };
}
