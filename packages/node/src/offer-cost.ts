import {
  ENGINE_KINDS,
  OFFER_PRICING_KINDS,
  PAYMENT_BINDING,
} from '@gyblos/protocol/constants';
import type { TokenPricesV2 } from '@gyblos/protocol/control-types';

import { NODE_CONFIG_ISSUE_CODES as CODE } from './constants';
import type { OfferEngine } from './node-config-engine';
import {
  integer,
  optional,
  requiredField,
  table,
  unknownKeys,
  type ConfigPath,
  type ConfigTable,
  type IssueList,
} from './node-config-fields';
import type { OfferPricing } from './node-config-offers';
import {
  atomicToUsdc,
  priceDecimalField,
  readPriceDecimal,
  usdcToAtomic,
} from './node-config-price';
import { RATE_FIELDS, tokenRates } from './node-config-rates';

export interface OfferCost {
  inputPerMtok: string;
  cachedInputPerMtok: string;
  cacheWritePerMtok: string;
  outputPerMtok: string;
  targetMarginBps?: number;
}

const MARGIN = 'target_margin_bps';
const WRITE = 'cache_write_per_mtok';
const SCALE = BigInt(PAYMENT_BINDING.bpsDenominator);
const COST_KEYS = [...Object.values(RATE_FIELDS), WRITE, MARGIN];

export function readOfferCost(
  entry: ConfigTable,
  path: ConfigPath,
  issues: IssueList,
  engine: OfferEngine | undefined,
): OfferCost | undefined {
  return optional(entry, 'cost', path, (value, at) => {
    const row = table(value, at, issues);
    if (!row) return undefined;
    const mark = issues.mark();
    const rate = (item: unknown, field: ConfigPath) =>
      priceDecimalField(item, field, issues);
    const { inputPerMtok, outputPerMtok, cachedInputPerMtok } = tokenRates(
      row,
      at,
      issues,
    );
    const write =
      engine?.kind === ENGINE_KINDS.ANTHROPIC && engine.promptCache
        ? requiredField(row, WRITE, at, issues, rate)
        : optional(row, WRITE, at, rate);
    const targetMarginBps = optional(row, MARGIN, at, (item, field) => {
      const target = integer(item, field, issues);
      if (target === undefined) return undefined;
      if (target < 0n || target >= SCALE || entry.free !== undefined)
        return issues.add(CODE.INVALID_VALUE, field);
      return Number(target);
    });
    unknownKeys(row, at, COST_KEYS, issues);
    if (
      !issues.cleanSince(mark) ||
      inputPerMtok === undefined ||
      outputPerMtok === undefined
    )
      return undefined;
    return {
      inputPerMtok,
      outputPerMtok,
      cachedInputPerMtok: cachedInputPerMtok ?? inputPerMtok,
      cacheWritePerMtok: write ?? inputPerMtok,
      ...(targetMarginBps !== undefined && { targetMarginBps }),
    };
  });
}

export function minimumOfferPrices(
  cost?: OfferCost,
): Required<TokenPricesV2> | undefined {
  if (cost?.targetMarginBps === undefined) return undefined;
  const share = SCALE - BigInt(cost.targetMarginBps);
  const floor = (rate: string) =>
    (usdcToAtomic(rate) * SCALE + share - 1n) / share;
  const cached = floor(cost.cachedInputPerMtok);
  const input = [
    floor(cost.inputPerMtok),
    floor(cost.cacheWritePerMtok),
  ].reduce((max, rate) => (rate > max ? rate : max), cached);
  return {
    inputAtomicPerMtok: input.toString(),
    cachedInputAtomicPerMtok: cached.toString(),
    outputAtomicPerMtok: floor(cost.outputPerMtok).toString(),
  };
}

export function applyMargin(
  price: OfferPricing,
  cost: OfferCost | undefined,
  path: ConfigPath,
  issues: IssueList,
): OfferPricing {
  const floor = minimumOfferPrices(cost);
  if (!floor || price.kind !== OFFER_PRICING_KINDS.PAID) return price;
  const higher = (manual: string, minimum: string) =>
    usdcToAtomic(manual) >= BigInt(minimum)
      ? manual
      : atomicToUsdc(BigInt(minimum));
  const inputPerMtok = higher(price.inputPerMtok, floor.inputAtomicPerMtok);
  const outputPerMtok = higher(price.outputPerMtok, floor.outputAtomicPerMtok);
  if (!readPriceDecimal(inputPerMtok).ok || !readPriceDecimal(outputPerMtok).ok)
    issues.add(CODE.PRICE_OUT_OF_RANGE, [...path, 'cost', MARGIN]);
  return {
    ...price,
    inputPerMtok,
    outputPerMtok,
    ...(price.cachedInputPerMtok !== undefined && {
      cachedInputPerMtok: higher(
        price.cachedInputPerMtok,
        floor.cachedInputAtomicPerMtok,
      ),
    }),
  };
}
