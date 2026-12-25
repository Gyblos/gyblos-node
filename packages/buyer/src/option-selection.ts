import { randomInt } from 'node:crypto';

import { SELLER_SELECTION_CODES } from '@gyblos/core/constants';
import {
  selectSellers,
  type KnownSeller,
  type SellerCandidate,
  type SellerSelectionResult,
} from '@gyblos/core/seller-selection';
import {
  REQUEST_OPTIONS,
  type RequestOption,
} from '@gyblos/protocol/constants';

import { FREE_CHAT_DETAILS } from './chat-constants';
import { BUYER_SELECTION, BUYER_SELECTION_CODES } from './constants';
import { tier } from './offer-race';
import { appliesEvery } from './option-refusals';
import type { VerifiedSelectionDependencies } from './selection';
import type { BuyerSelectionConfig } from './selection-config';

type Selected = Extract<SellerSelectionResult, { ok: true }>;
const { PINNED_IN_COOLDOWN, PRICE_ABOVE_BUDGET, RATE_LIMITED } =
  SELLER_SELECTION_CODES;
const elsewhere = (
  { code }: Exclude<SellerSelectionResult, { ok: true }>,
  { maxAtomic }: BuyerSelectionConfig['request'],
) =>
  code === RATE_LIMITED ||
  code === PINNED_IN_COOLDOWN ||
  (code === PRICE_ABOVE_BUDGET && maxAtomic !== '0');
const JSON_DETAILS = [
  FREE_CHAT_DETAILS.noJsonSeller,
  FREE_CHAT_DETAILS.jsonRefused,
] as const;
const MISSING_DETAILS: Partial<
  Record<RequestOption, readonly [any: string, pinned: string]>
> = {
  [REQUEST_OPTIONS.PARALLEL_TOOL_CALLS]: [
    FREE_CHAT_DETAILS.noOneCallSeller,
    FREE_CHAT_DETAILS.oneCallRefused,
  ],
  [REQUEST_OPTIONS.JSON_OBJECT]: JSON_DETAILS,
  [REQUEST_OPTIONS.JSON_SCHEMA]: JSON_DETAILS,
  [REQUEST_OPTIONS.JSON_WITH_TOOLS]: [
    FREE_CHAT_DETAILS.noJsonToolsSeller,
    FREE_CHAT_DETAILS.jsonToolsRefused,
  ],
};
function missingDetail(name: RequestOption | undefined, pinned: boolean) {
  const [any, only] = (name && MISSING_DETAILS[name]) ?? [
    FREE_CHAT_DETAILS.noSamplingSeller,
    FREE_CHAT_DETAILS.samplingRefused,
  ];
  return pinned ? only : any;
}
const levelOf = ({ candidates }: Selected) => Math.max(...candidates.map(tier));

export function optionRounds(
  { request, pinnedNodeId, previousSeller }: BuyerSelectionConfig,
  {
    now = Date.now,
    random = () =>
      randomInt(BUYER_SELECTION.randomRange) / BUYER_SELECTION.randomRange,
    stats,
    optionRefusals: refusals,
  }: Pick<
    VerifiedSelectionDependencies,
    'now' | 'random' | 'stats' | 'optionRefusals'
  >,
) {
  const { optionNeeds: asked, selection } = request;
  const select = (sellers: readonly KnownSeller[]) =>
    selectSellers({
      request,
      sellers,
      stats,
      pinnedNodeId,
      previousSeller,
      now: now(),
      random,
    });
  let chosen: readonly SellerCandidate[] = [];
  let narrowed = false;
  let relaxed = false;
  const applies = (nodeId: string, names: readonly RequestOption[] = []) =>
    !refusals?.refused(nodeId, selection, names, now()).length;
  const whole = appliesEvery(request, now, refusals);
  const applying = (
    sellers: readonly KnownSeller[],
    names: readonly RequestOption[],
  ) => sellers.filter(({ catalog }) => applies(catalog.nodeId, names));
  return {
    choose(sellers: readonly KnownSeller[]) {
      const any = select(sellers);
      if (!asked || !any.ok) return any;
      const able = applying(sellers, asked.required);
      const needed = select(able);
      if (!needed.ok && elsewhere(needed, request)) return needed;
      if (!needed.ok)
        return {
          ok: false as const,
          code: BUYER_SELECTION_CODES.NO_OFFER,
          detail: missingDetail(
            asked.required.find(
              (name) => !select(applying(sellers, [name])).ok,
            ) ?? asked.required[0],
            pinnedNodeId !== undefined,
          ),
        };
      const serving = able.filter(({ catalog }) => whole?.(catalog));
      const wanted =
        relaxed || serving.length === able.length ? needed : select(serving);
      narrowed =
        wanted !== needed && wanted.ok && levelOf(wanted) >= levelOf(needed);
      const kept = able.filter(
        (known) =>
          serving.includes(known) || known.catalog.nodeId === previousSeller,
      );
      const withPrevious = narrowed ? select(kept) : needed;
      const selected = withPrevious.ok ? withPrevious : needed;
      chosen = selected.candidates;
      return selected;
    },
    again() {
      const widen = narrowed;
      const learned = chosen.some(
        ({ nodeId }) => !applies(nodeId, asked?.required),
      );
      relaxed ||= narrowed;
      narrowed = false;
      chosen = [];
      return widen || learned;
    },
  };
}
export type OptionRounds = ReturnType<typeof optionRounds>;
