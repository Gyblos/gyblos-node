import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import type { Endpoint } from '@number0/iroh';
import { SOLANA_MAINNET_CAIP2 } from '@x402/svm';

import { waitingPorts } from '@gyblos/buyer/paid-stop';
import { MAINNET_GYBLOS_TREASURY } from '@gyblos/config';
import { CHANNEL_RECHARGE } from '@gyblos/config/batch-session';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { createSellerBatchSession } from '@gyblos/node/batch-seller';
import { CHANNEL_WHEN_EXHAUSTED } from '@gyblos/node/buyer-init-constants';
import { createBuyerSessionPool } from '@gyblos/node/buyer-session-pool';
import { recountedMeter } from '@gyblos/node/free-meter';
import {
  createBatchBuyer,
  inspectBatchPool,
  inspectBatchSession,
  openBatchBuyerPool,
  renewBatchSession,
} from '@gyblos/payments-upto/batch-session';
import {
  ENGINE_DONE_REASONS,
  FREE_CHAT_ROLES,
} from '@gyblos/protocol/constants';
import type { EngineInput } from '@gyblos/protocol/engine';
import {
  SESSION_CODES,
  SESSION_STATES,
  sessionFail,
} from '@gyblos/protocol/payment-session';
import type { SessionTopUp } from '@gyblos/protocol/session-top-up';
import type { DiagnosticSink } from '@gyblos/runtime/diagnostics';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';
import type { BatchChannelService } from '@gyblos/transport-iroh/batch-server';
import { serveIroh } from '@gyblos/transport-iroh/iroh-server';

import { blockTestMeter } from './batch-block-product';
import { batchDeferred } from './batch-deferred';
import { batchOfferFixture } from './batch-iroh-offer';
import { batchLoopback } from './batch-loopback';
import { batchNativeFinancial } from './batch-native';

type TopUp = (request: SessionTopUp) => Promise<string>;
type Policy = Parameters<typeof createBuyerSessionPool>[0]['policy'];

const TOKEN_ATOMIC = 8;
const INPUT_TOKENS = 2;
const DEPOSIT_ATOMIC = '30000';

interface Peers {
  buyer: Endpoint;
  seller: Endpoint;
}
function nativeWire({ buyer, seller }: Peers, service: BatchChannelService) {
  const server = serveIroh(
    seller,
    'http://127.0.0.1:1',
    false,
    undefined,
    undefined,
    undefined,
    undefined,
    service,
  );
  const destination = { id: () => seller.id(), relayUrl: () => null };
  return {
    endpoint: {
      id: () => buyer.id(),
      connect(remote: BatchDestination, alpn: number[]) {
        assert.equal(remote.id().toString(), seller.id().toString());
        return buyer.connect(seller.addr(), alpn);
      },
    },
    destination,
    close: () => server.close(),
    reset: () => assert.fail('The reset fixture requires loopback TCP'),
  };
}

export async function rechargingPool(
  t: TestContext,
  {
    topUp = (request, send) => send(request),
    policy: patch,
    supported = true,
    peers,
    wallet,
    generating,
    retired,
    blocks = false,
    blockWindow,
    tokenAtomic = TOKEN_ATOMIC,
    topUpIdleMs,
    openingAtomic = DEPOSIT_ATOMIC,
    onWaited,
    dearer = false,
  }: {
    topUp?: (request: SessionTopUp, send: TopUp) => Promise<string>;
    policy?: Partial<Policy>;
    supported?: boolean;
    peers?: Peers;
    wallet?: () => Promise<string | null>;
    generating?: (input: EngineInput) => Promise<void>;
    retired?: () => boolean;
    blocks?: boolean;
    blockWindow?: number;
    tokenAtomic?: number;
    topUpIdleMs?: number;
    openingAtomic?: string;
    onWaited?: (requestId: string) => void;
    dearer?: boolean;
  } = {},
) {
  const clock = { now: 1_800_000_000_000 };
  t.mock.method(Date, 'now', () => clock.now);
  const rig = await batchNativeFinancial(
    () => clock.now,
    {
      buyerNodeId: peers?.buyer.id().toString() ?? '12'.repeat(32),
      sellerNodeId: peers?.seller.id().toString() ?? '34'.repeat(32),
    },
    {
      network: SOLANA_MAINNET_CAIP2,
      depositAtomic: openingAtomic,
      maxInFlight: blockWindow,
      signers: {
        funds: 200_000n,
        usdc: true,
        treasury: MAINNET_GYBLOS_TREASURY,
      },
    },
  );
  t.after(() => rig.dispose());
  rig.sellerOptions.idleMs = 24 * 60 * 60_000;
  if (blockWindow) rig.sellerOptions.pollMs = 600_000;
  await rig.restart();
  const offer = await batchOfferFixture(rig.terms, rig.owner, () => clock.now);
  if (tokenAtomic !== TOKEN_ATOMIC) {
    const price = String(tokenAtomic * 1_000_000);
    Object.assign(offer.base.prices, {
      inputAtomicPerMtok: price,
      outputAtomicPerMtok: price,
    });
  }
  const meter = blocks
    ? { ...offer.meter, stablePrefix: blockTestMeter.stablePrefix }
    : offer.meter;
  offer.live.meter = recountedMeter(meter);
  const sent: SessionTopUp[] = [];
  const events: Parameters<DiagnosticSink>[0][] = [];
  const service = createSellerBatchSession({
    session: rig.seller(),
    terms: rig.terms,
    offers: () => [offer.live],
    now: () => clock.now,
  });
  const handler: BatchChannelService = {
    ...service,
    channelOpen: (peer) =>
      peer === rig.terms.buyerNodeId &&
      rig.seller().snapshot().state === SESSION_STATES.OPEN,
    ...(supported && {
      topUp: (request, peer) => {
        sent.push(request);
        return topUp(request, (each) => {
          const seller = rig.seller();
          assert.ok(seller.topUp);
          return seller.topUp(each, peer);
        });
      },
    }),
  };
  const wire = peers
    ? nativeWire(peers, handler)
    : await batchLoopback(handler, rig.terms, blocks, undefined, topUpIdleMs);
  t.after(wire.close);
  const paths = batchPoolPathsIn({ GYBLOS_HOME: join(rig.root, 'multi') });
  const policy: Policy = {
    depositAtomic: DEPOSIT_ATOMIC,
    lifetimeMs: rig.terms.expiresAt - clock.now,
    withdrawDelaySeconds: rig.terms.withdrawDelaySeconds,
    ...(patch ?? {
      whenExhausted: CHANNEL_WHEN_EXHAUSTED.CONTINUE,
      renewalBudgetAtomic: '1000000',
    }),
  };
  const selections: Parameters<typeof waitingPorts>[0]['selections'] &
    Map<string, object> = new Map();
  const open = () =>
    createBuyerSessionPool({
      policy,
      openingSupportsBlocks: blockWindow ? true : undefined,
      recharger: waitingPorts({ selections }).recharger,
      retired,
      onWaited,
      diagnostics: (event) => void events.push(event),
      inspect: () => inspectBatchPool(paths),
      pool: () =>
        openBatchBuyerPool({
          paths,
          maxInFlight: blockWindow,
          now: () => clock.now,
          totalDepositAtomic: policy.renewalBudgetAtomic,
          backend: async (child) => ({
            inspect: () => inspectBatchSession(child),
            create: (terms) =>
              createBatchBuyer({ ...rig.buyerOptions, terms, paths: child }),
            renew: async (expectedChannelId, terms, _switch, retire, pooled) =>
              renewBatchSession({
                paths: child,
                expectedChannelId,
                terms,
                retire,
                pooled,
                now: () => clock.now,
                observe: rig.observe,
              }),
            observe: rig.observe,
            availableBalance:
              wallet ??
              (async () => String(await rig.vm.balance(rig.vm.payer.address))),
          }),
        }),
      now: () => clock.now,
      meter,
      unresolved: async () => false,
      verify: async () => {},
      endpoint: wire.endpoint,
      destination: () => wire.destination,
    });
  let host = open();
  t.after(() => host.close());
  let asked = 0;
  let { messages } = offer.input;
  const ask = async (
    tokens: number,
    maxTokens = tokens,
    signal = AbortSignal.timeout(20_000),
  ) => {
    if (asked > 0) clock.now++;
    offer.generate(async (input) => {
      await generating?.(input);
      const text = 'x '.repeat(tokens / 2);
      if (blocks) await input.onText?.(text);
      return {
        text,
        finishReason: ENGINE_DONE_REASONS.STOP,
        usage: {
          inputTokens: INPUT_TOKENS,
          outputTokens: tokens,
          totalDurationNs: 0,
          loadDurationNs: 0,
          inputDurationNs: 0,
          outputDurationNs: 0,
        },
      };
    });
    const quote = await offer.quote(++asked, {
      ...(blockWindow && { blockWindow }),
      maxTokens,
      maxAtomic: String((maxTokens + INPUT_TOKENS) * tokenAtomic),
    });
    selections.set(
      quote.offer.requestId,
      dearer ? { raisedFrom: quote.offer.prices } : {},
    );
    return host.execute(quote, { ...offer.input, messages, maxTokens }, signal);
  };
  const stored = async () => (await inspectBatchPool(paths))[0]?.stored;
  const until = async (
    check: (
      row: NonNullable<Awaited<ReturnType<typeof stored>>>,
    ) => boolean | undefined,
  ) => {
    const deadline = performance.now() + 10_000;
    for (;;) {
      const row = await stored();
      if (row && check(row)) return row;
      assert.ok(performance.now() < deadline, JSON.stringify(row?.recharged));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  return {
    rig,
    clock,
    paths,
    sent,
    events,
    ask,
    stored,
    until,
    wire,
    host: () => host,
    nextQuestion(content: string) {
      messages = [{ role: FREE_CHAT_ROLES.USER, content }];
    },
    loseAcceptance(collected = false, part = 0) {
      const seller = rig.seller();
      const lose = async () => {
        wire.reset();
        return sessionFail(SESSION_CODES.UNAVAILABLE);
      };
      const { accept, acceptBlock } = seller;
      seller.accept = async (...args) => {
        if (collected) await accept.call(seller, ...args);
        return lose();
      };
      seller.acceptBlock = async (...args) => {
        if (args[0].index < part) return acceptBlock.call(seller, ...args);
        if (collected) await acceptBlock.call(seller, ...args);
        return lose();
      };
    },
    async restart() {
      await host.close();
      host = open();
    },
  };
}

export function holdChainRead(f: Awaited<ReturnType<typeof rechargingPool>>) {
  const reading = batchDeferred<void>();
  const release = batchDeferred<void>();
  const read = f.rig.buyerOptions.chainDeposit;
  assert.ok(read);
  f.rig.buyerOptions.chainDeposit = async (...args) => {
    reading.resolve();
    await release.promise;
    return read(...args);
  };
  return { reading, release };
}

export async function abandonWhileWaiting(
  t: TestContext,
  f: Awaited<ReturnType<typeof rechargingPool>>,
  tokens: number,
) {
  const abandoned = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const mocked = t.mock.method(AbortSignal, 'timeout', (ms: number) => {
    if (ms === CHANNEL_RECHARGE.questionWaitMs)
      setImmediate(() => abandoned.abort());
    return timeout(ms);
  });
  await assert.rejects(f.ask(tokens, tokens, abandoned.signal));
  mocked.mock.restore();
  assert.equal(abandoned.signal.aborted, true);
}

export function whileClosing(
  f: Awaited<ReturnType<typeof rechargingPool>>,
  run: () => void,
) {
  const seller = f.rig.seller();
  const close = seller.close.bind(seller);
  seller.close = async () => {
    run();
    await new Promise((resolve) => setTimeout(resolve, 300));
    return close();
  };
}
