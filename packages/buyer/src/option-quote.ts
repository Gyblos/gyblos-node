import type { SellerCandidate } from '@gyblos/core/seller-selection';
import { CONTROL_CODES, type RequestOption } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';

import { BUYER_SELECTION_CODES, SELLER_FAILURE_PHASES } from './constants';
import { SellerRefusal } from './control';
import { quoteAnswer, type answerTerms } from './long-answer';
import type { OptionRefusals } from './option-refusals';
import type {
  BuyerControlClient,
  VerifiedSelectionDependencies,
} from './selection';
import {
  BuyerSelectionError,
  type BuyerSelectionConfig,
} from './selection-config';
import {
  reportSellerFailure,
  type SellerFailureReporter,
} from './seller-failures';

type Request = BuyerSelectionConfig['request'];

const quoteFields = (
  request: Request,
  buyer: string,
  { reasoning }: Pick<SellerCandidate, 'reasoning'>,
) => ({
  buyer,
  selection: request.selection,
  reasoning,
  priceCeilings: request.priceCeilings,
  network: request.network,
  asset: request.asset,
  ...(request.tools ? { tools: true as const } : {}),
});

async function quoteOptions(
  { optionNeeds: asked, selection }: Pick<Request, 'optionNeeds' | 'selection'>,
  nodeId: string,
  quote: (options?: RequestOption[]) => Promise<SignedOfferV2>,
  now: () => number,
  signal: AbortSignal,
  refusals?: OptionRefusals,
): Promise<SignedOfferV2> {
  if (!asked) return quote();
  const known = refusals?.refused(nodeId, selection, asked.wanted, now()) ?? [];
  const optional = asked.wanted.filter(
    (name) => !asked.required.includes(name),
  );
  const left = refusals?.doubted(nodeId, selection, optional, now()) ?? [];
  const names = asked.wanted.filter(
    (name) => !known.includes(name) && !left.includes(name),
  );
  const check = (missing: readonly RequestOption[]) => {
    if (missing.some((name) => asked.required.includes(name)))
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.OPTIONS);
  };
  const refuse = (missing: readonly RequestOption[]) => {
    refusals?.add(nodeId, selection, missing, now());
    check(missing);
  };
  check(known);
  if (!names.length) return quote();
  let signed: SignedOfferV2;
  try {
    signed = await quote(names);
  } catch (error) {
    if (
      signal.aborted ||
      !(error instanceof SellerRefusal) ||
      error.code !== CONTROL_CODES.INVALID
    )
      throw error;
    refuse(names);
    return quote();
  }
  refuse(names.filter((name) => !signed.offer.options?.includes(name)));
  return signed;
}

export function requestQuote(
  ask: (
    params: Parameters<BuyerControlClient['requestOffer']>[0],
    signal: AbortSignal,
  ) => Promise<SignedOfferV2>,
  candidate: SellerCandidate,
  config: BuyerSelectionConfig,
  dependencies: VerifiedSelectionDependencies,
  terms: Awaited<ReturnType<typeof answerTerms>>,
  now: () => number,
  signal: AbortSignal,
) {
  const { nodeId } = candidate;
  const asked = quoteFields(config.request, dependencies.buyer, candidate);
  return quoteOptions(
    config.request,
    nodeId,
    (options) =>
      quoteAnswer(
        options ? { standard: terms.long ?? terms.standard } : terms,
        (answer) =>
          ask({ ...asked, ...answer, ...(options && { options }) }, signal),
        nodeId,
        now,
        signal,
        dependencies.longRefusals,
      ),
    now,
    signal,
    dependencies.optionRefusals,
  );
}

export function reportedOptions(
  error: unknown,
  nodeId: string,
  { onSellerFailure }: { onSellerFailure?: SellerFailureReporter },
) {
  const refused =
    error instanceof BuyerSelectionError &&
    error.code === BUYER_SELECTION_CODES.OPTIONS;
  if (refused)
    reportSellerFailure(onSellerFailure, {
      nodeId,
      phase: SELLER_FAILURE_PHASES.QUOTE,
      code: error.code,
    });
  return refused;
}
