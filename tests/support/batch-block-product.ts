// Product buyer/seller fixture uses a deterministic synthetic engine and actual SDK/private journals over TCP.
import type { TestContext } from 'node:test';

import {
  createBuyerBatchSession,
  type BuyerStopping,
} from '@gyblos/node/batch-buyer';
import {
  createSellerBatchSession,
  type SellerBatchSessionOptions,
} from '@gyblos/node/batch-seller';
import type { OverbilledKind } from '@gyblos/node/constants';
import { recountedMeter } from '@gyblos/node/free-meter';
import type { BuyerReceiptEvidence } from '@gyblos/node/receipts';
import { createSellerStops } from '@gyblos/node/stopped-generation';
import {
  CONTROL_METERING_MODES,
  ENGINE_DONE_REASONS,
  OFFER_PRICING_KINDS,
} from '@gyblos/protocol/constants';
import type { ChatTokenizer } from '@gyblos/protocol/engine';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';
import type { RouteProbe } from '@gyblos/transport-iroh';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';

import { batchOfferFixture } from './batch-iroh-offer';
import { batchLoopback } from './batch-loopback';
import { sessionRig } from './batch-session';

export const BLOCK_TEXT = 'aa bb cc';
export function trailingBlockByte(
  t: TestContext,
  { endpoint }: Awaited<ReturnType<typeof batchLoopback>>,
  revealed: () => boolean,
) {
  const dial = endpoint.connect.bind(endpoint);
  t.mock.method(
    endpoint,
    'connect',
    async (...args: Parameters<typeof dial>) => {
      const link = await dial(...args);
      const open = link.openBi.bind(link);
      t.mock.method(link, 'openBi', async () => {
        const pair = await open();
        const read = pair.recv.read.bind(pair.recv);
        t.mock.method(pair.recv, 'read', async (size: number) =>
          revealed() ? [1] : read(size),
        );
        return pair;
      });
      return link;
    },
  );
}
export const blockTestMeter: ChatTokenizer = {
  input: () => 2,
  chat: () => 2,
  count: (text) => text.length,
  stablePrefix(text, target = Number.MAX_SAFE_INTEGER) {
    let characters = 0;
    for (const match of text.matchAll(/[A-Za-z0-9] /g)) {
      characters = match.index + 1;
      if (characters >= target) break;
    }
    return { characters, tokens: characters };
  },
};
export function configureBlockEngine(
  offers: Awaited<ReturnType<typeof batchOfferFixture>>,
) {
  offers.live.meter = recountedMeter(blockTestMeter);
  offers.live.meteringMode = offers.base.meteringMode;
  offers.live.selection = offers.base.selection;
  offers.live.model = offers.base.model;
  offers.live.offer = {
    kind: OFFER_PRICING_KINDS.PAID,
    modelId: offers.base.selection.modelId,
    reasoning: offers.live.offer.reasoning,
    prices: offers.base.prices,
  };
  offers.generate(async (input) => {
    for (const text of BLOCK_TEXT) {
      input.signal?.throwIfAborted();
      await input.onText?.(text);
    }
    return {
      text: BLOCK_TEXT,
      finishReason: ENGINE_DONE_REASONS.STOP,
      usage: {
        inputTokens: 2,
        outputTokens: BLOCK_TEXT.length,
        totalDurationNs: 0,
        loadDurationNs: 0,
        inputDurationNs: 0,
        outputDurationNs: 0,
      },
    };
  });
}
export async function blockProduct(
  options: Pick<SellerBatchSessionOptions, 'telemetry' | 'receipts'> & {
    receipt?: (evidence: BuyerReceiptEvidence) => void | Promise<void>;
    // false runs the same paid session without blocks (no stable-prefix meter, no block transport).
    blocks?: boolean;
    progress?: () => void;
    settleInterrupted?: boolean;
    diagnostics?: DiagnosticSink;
    route?: RouteProbe;
    enter?: Parameters<typeof batchLoopback>[5];
    // Adjusts the seller's live offer after the block engine is set, e.g. to declare usage.
    offer?: (offers: Awaited<ReturnType<typeof batchOfferFixture>>) => void;
    declared?: boolean;
    // The seller serves each connection in the protocol it asks for, as Iroh does, so one channel can
    // carry block and whole-response requests.
    perConnection?: boolean;
    meter?: ChatTokenizer;
    meterFor?: (modelId: string) => ChatTokenizer;
    blockTargetTokens?: number;
    depositAtomic?: string;
    maxInFlight?: number;
    managed?: Pick<
      Parameters<typeof createBuyerBatchSession>[0],
      'credentialId' | 'beforeInference' | 'unsentRelease'
    > & {
      network: string;
      mint: string;
    };
    onUndelivered?: (nodeId: string) => void;
    onOverbilled?: (nodeId: string, kind: OverbilledKind) => void;
    stopping?: (requestId: string) => BuyerStopping | undefined;
    olderSeller?: boolean;
  } = {},
) {
  await using setup = new AsyncDisposableStack();
  const f = await sessionRig({
    buyerNodeId: '12'.repeat(32),
    sellerNodeId: '34'.repeat(32),
    transaction: 'SyntheticClose',
    network: options.managed?.network,
    mint: options.managed?.mint,
    depositAtomic: options.depositAtomic,
    maxInFlight: options.maxInFlight,
  });
  setup.defer(() => f.dispose());
  const offers = await batchOfferFixture(
    f.terms,
    f.owner,
    f.now,
    options.maxInFlight,
  );
  configureBlockEngine(offers);
  options.offer?.(offers);
  const stops = createSellerStops();
  const session = createSellerBatchSession({
    telemetry: options.telemetry,
    receipts: options.receipts,
    session: f.seller(),
    terms: f.terms,
    offers: () => [offers.live],
    now: f.now,
    blockTargetTokens:
      'blockTargetTokens' in options ? options.blockTargetTokens : 2,
  });
  const service: BatchChannelService = {
    ...session,
    ...(options.olderSeller ? {} : { stop: stops.stop }),
    exchange: (
      request,
      peer,
      signal,
      onDelta,
      blocks,
      mode,
      route,
      onFragment,
    ) =>
      stops.run(request, peer, (halt) =>
        session.exchange(
          request,
          peer,
          signal,
          onDelta,
          blocks,
          mode,
          route,
          onFragment,
          halt,
        ),
      ),
  };
  const blocks = options.blocks ?? true;
  // A real Iroh server takes blocks from the protocol the buyer asks for; this loopback fixes it up front.
  const wire = await batchLoopback(
    service,
    f.terms,
    options.perConnection ? 'alpn' : blocks && !options.declared,
    options.route,
    undefined,
    options.enter,
  );
  setup.defer(() => wire.close());
  const openingQuote = await offers.quote(
    0,
    options.declared ? { meteringMode: CONTROL_METERING_MODES.DECLARED } : {},
  );
  const buyer = createBuyerBatchSession({
    ...wire,
    transport: { onProgress: options.progress },
    terms: f.terms,
    buyer: f.buyer,
    meter: blocks
      ? (options.meter ?? blockTestMeter)
      : { ...(options.meter ?? blockTestMeter), stablePrefix: undefined },
    meterFor: options.meterFor,
    now: f.now,
    unresolved: async () => false,
    verify: async () => {},
    observe: f.sellerOptions.observe,
    receipt: options.receipt,
    openingQuote,
    settleInterrupted: options.settleInterrupted,
    diagnostics: options.diagnostics,
    onUndelivered: options.onUndelivered,
    onOverbilled: options.onOverbilled,
    stopping: options.stopping,
    credentialId: options.managed?.credentialId,
    beforeInference: options.managed?.beforeInference,
    unsentRelease: options.managed?.unsentRelease,
  });
  setup.defer(() => buyer.settled());
  setup.defer(() => buyer.disconnect());
  const resources = setup.move();
  return {
    f,
    buyer,
    offers,
    service,
    wire,
    close: () => resources.disposeAsync(),
  };
}
