import { createHmac, randomUUID } from 'node:crypto';

import { cachedInput } from '@gyblos/core/engine-provider';
import { ENGINE_KINDS } from '@gyblos/protocol/constants';
import type { Engine, EngineUsage } from '@gyblos/protocol/engine';
import type { SessionBill } from '@gyblos/protocol/payment-session';

import { billRevenue } from './batch-receipts';
import { USDC_ATOMIC_UNITS_PER_USDC } from './constants';
import { engineTraits } from './engine-evidence';
import type { OfferCost } from './node-config';
import { pricePerMtokToAtomicPerMtok } from './node-config-price';
import type { EarningsRecorder, EarningsSample } from './offer-earnings';
import type { SellerOfferSettings } from './seller-settings';

function ratesFor(cost: OfferCost) {
  const rate = pricePerMtokToAtomicPerMtok;
  const input = rate(cost.inputPerMtok);
  const output = rate(cost.outputPerMtok);
  const read = rate(cost.cachedInputPerMtok);
  const write = rate(cost.cacheWritePerMtok);
  return (usage: EngineUsage, net: bigint): EarningsSample | undefined => {
    const {
      inputTokens,
      outputTokens,
      cachedInputTokens = 0,
      cacheWriteInputTokens = 0,
      additionalOutputTokens = 0,
    } = usage;
    const tokens = [
      inputTokens,
      outputTokens,
      cachedInputTokens,
      cacheWriteInputTokens,
      additionalOutputTokens,
    ];
    if (
      net < 0n ||
      tokens.some((value) => !Number.isSafeInteger(value) || value < 0) ||
      cachedInputTokens + cacheWriteInputTokens > inputTokens
    )
      return undefined;
    const saves =
      BigInt(cachedInputTokens) * (input - read) +
      BigInt(cacheWriteInputTokens) * (input - write);
    const costTotal =
      BigInt(inputTokens) * input +
      (BigInt(outputTokens) + BigInt(additionalOutputTokens)) * output -
      saves;
    return {
      costPicoUsd: String(costTotal),
      revenuePicoUsd: String(net * USDC_ATOMIC_UNITS_PER_USDC),
      savingsPicoUsd: String(saves),
    };
  };
}

export function upstreamFor(
  settings: SellerOfferSettings,
  earnings?: EarningsRecorder,
) {
  const { engine } = settings.engine;
  const scope =
    engine.kind === ENGINE_KINDS.OPENAI && engine.promptCache
      ? randomUUID()
      : undefined;
  const estimate =
    settings.cost && earnings ? ratesFor(settings.cost) : undefined;
  if (!scope && !estimate) return undefined;
  const { modelId } = settings.offer;
  return {
    cacheKey: scope
      ? (peer: string) => createHmac('sha256', scope).update(peer).digest('hex')
      : undefined,
    record:
      estimate && earnings
        ? (usage: EngineUsage | undefined, net: bigint | undefined) => {
            earnings.record(
              modelId,
              usage && net !== undefined ? estimate(usage, net) : undefined,
            );
          }
        : undefined,
  };
}

export type OfferUpstream = NonNullable<ReturnType<typeof upstreamFor>>;

interface UpstreamOffer {
  engine: Engine;
  upstream?: OfferUpstream;
}

export function upstreamRequest(
  { engine, upstream }: UpstreamOffer,
  peer: string,
) {
  if (!upstream) return undefined;
  let usage: EngineUsage | undefined;
  let attempted = false;
  const tracked: Engine = {
    ...engineTraits(engine),
    async generate(input) {
      const promptCacheKey = upstream.cacheKey?.(peer);
      attempted = true;
      let reads: number | undefined;
      const result = await engine.generate({
        ...input,
        ...(promptCacheKey && { promptCacheKey }),
        onCachedInput(tokens) {
          reads = tokens;
          input.onCachedInput?.(tokens);
        },
      });
      if (!result.uncounted) {
        const raw = result.usage;
        const cached = cachedInput(
          reads ?? raw.cachedInputTokens,
          raw.inputTokens,
        );
        usage = { ...raw, cachedInputTokens: cached };
      }
      return result;
    },
  };
  return {
    engine: tracked,
    finish(revenue: () => bigint | undefined = () => 0n) {
      if (!attempted || !upstream.record) return;
      try {
        upstream.record(usage, revenue());
      } catch {
        return;
      }
    },
  };
}

function windowEarnings(protocolFeeBps: number) {
  let previous: SessionBill | undefined;
  let net: bigint | undefined = 0n;
  return {
    accept(bill: SessionBill) {
      if (net === undefined) return;
      try {
        net += billRevenue(bill, protocolFeeBps, previous);
        previous = bill;
      } catch {
        net = undefined;
      }
    },
    total: (bill: SessionBill) => (previous === bill ? net : undefined),
  };
}

export async function withChannelEarnings<
  T extends UpstreamOffer,
  R extends { bill: SessionBill },
>(
  offer: T,
  peer: string,
  protocolFeeBps: number,
  windowed: boolean,
  run: (tracked: T, accepted?: (bill: SessionBill) => void) => Promise<R>,
) {
  const attempt = upstreamRequest(offer, peer);
  if (!attempt) return run(offer);
  const window =
    windowed && offer.upstream?.record
      ? windowEarnings(protocolFeeBps)
      : undefined;
  let bill: SessionBill | undefined;
  try {
    const result = await run(
      { ...offer, engine: attempt.engine },
      window?.accept,
    );
    bill = result.bill;
    return result;
  } finally {
    attempt.finish(
      () =>
        bill &&
        (window ? window.total(bill) : billRevenue(bill, protocolFeeBps)),
    );
  }
}
