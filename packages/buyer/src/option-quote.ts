import type { SellerCandidate } from '@gyblos/core/seller-selection';
import { CONTROL_CODES, type RequestOption } from '@gyblos/protocol/constants';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';

import { BUYER_SELECTION_CODES, SELLER_FAILURE_PHASES } from './constants';
import { SellerRefusal } from './control';
import type { OptionRefusals } from './option-refusals';
import {
  BuyerSelectionError,
  type BuyerSelectionConfig,
} from './selection-config';
import {
  reportSellerFailure,
  type SellerFailureReporter,
} from './seller-failures';

type Request = BuyerSelectionConfig['request'];

export const quoteFields = (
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

export async function quoteOptions(
  { optionNeeds: asked, selection }: Pick<Request, 'optionNeeds' | 'selection'>,
  nodeId: string,
  quote: (options?: RequestOption[]) => Promise<SignedOfferV2>,
  now: () => number,
  signal: AbortSignal,
  refusals?: OptionRefusals,
): Promise<SignedOfferV2> {
  if (!asked) return quote();
  const known = refusals?.refused(nodeId, selection, asked.wanted, now()) ?? [];
  const names = asked.wanted.filter((name) => !known.includes(name));
  const refuse = (missing: readonly RequestOption[]) => {
    refusals?.add(nodeId, selection, missing, now());
    if (missing.some((name) => asked.required.includes(name)))
      throw new BuyerSelectionError(BUYER_SELECTION_CODES.OPTIONS);
  };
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
