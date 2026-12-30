import {
  channelUnchecked,
  pinnedFundingNotice,
  welcomeCovered,
  type BuyerFunding,
} from '../funding/model';
import { MONEY_COPY } from '../money-copy';
import { chatBudgetReady, paidSellerLimitNotice } from '../x402-model';
import { chatReasoningChoice, type ReasoningSelection } from './chat-reasoning';
import { MODEL_SOURCE } from './constants';
import type { ModelOption } from './model-types';
import type { X402View } from './useX402';

type Props = {
  x402?: X402View;
  model: ModelOption;
  models: readonly ModelOption[];
  confirmedPolicy?: string;
  checking?: string;
  funding: BuyerFunding | null;
  loading: boolean;
  reasoning: ReasoningSelection | null;
};

type Listing = {
  credit: boolean;
  x402?: X402View;
  model: ModelOption;
  confirmedPolicy?: string;
  freeOnly: boolean;
  freeListingMismatch: boolean;
  unsupportedListing: boolean;
};

function budgetReady(
  x402: X402View | undefined,
  model: ModelOption,
  freeOnly: boolean,
) {
  return (
    x402 &&
    !!x402.state.policy &&
    chatBudgetReady(
      x402.state.summary.active,
      !!model.offerId,
      !!freeOnly,
      !!model.automatic,
      x402.state.policy.maxAtomic,
    ) &&
    !x402.state.summary.blocked &&
    (freeOnly ||
      !x402.state.summary.active ||
      x402.state.summary.policy?.policyId === x402.state.policy.policyId)
  );
}

function listingNotice({
  credit,
  x402,
  model,
  confirmedPolicy,
  freeOnly,
  freeListingMismatch,
  unsupportedListing,
}: Listing) {
  const usingX402 = !!x402;
  return usingX402 &&
    x402?.state.policy &&
    x402.state.policy.maxAtomic !== '0' &&
    !model.offerId &&
    !model.automatic &&
    !freeOnly
    ? 'Choose a seller in the model menu before sending.'
    : usingX402 && !model.offerId && unsupportedListing
      ? 'The current catalog cannot confirm this seller and price. Refresh the model list before sending.'
      : usingX402 &&
          (model.offerId || model.automatic) &&
          x402?.state.policy?.policyId !== confirmedPolicy
        ? model.automatic
          ? 'Select Auto again for the current buyer.'
          : 'Select the seller again to confirm the current channel terms.'
        : freeListingMismatch
          ? 'Select the free model served by this buyer.'
          : usingX402 && x402 && model.offerId
            ? paidSellerLimitNotice(
                x402.state.policy,
                x402.state.summary,
                credit,
              )
            : undefined;
}

function composerChannelNotice(
  funding: BuyerFunding | null,
  x402: X402View | undefined,
) {
  const notice = pinnedFundingNotice(
    funding,
    x402?.state.policy,
    x402?.state.channels,
  );
  return notice && channelUnchecked(funding) ? MONEY_COPY.channelCheck : notice;
}

function buyerModelFor(x402: X402View | undefined, model: ModelOption) {
  const buyerModel: ModelOption = {
    id: x402?.state.policy?.model ?? model.id,
    name:
      x402?.state.policy?.maxAtomic !== '0'
        ? 'Choose a seller'
        : (x402?.state.policy?.model ?? model.name),
    free: x402?.state.policy?.maxAtomic === '0',
    input: 0,
    output: 0,
  };
  return buyerModel;
}

export function chatSendState(props: Props) {
  const { x402, model, models, confirmedPolicy, funding, loading } = props;
  const usingX402 = !!x402;
  const freeOnly =
    model.source === MODEL_SOURCE.ANNOUNCED &&
    model.free &&
    x402?.state.policy?.maxAtomic !== '0';
  const freeListingMismatch =
    usingX402 &&
    model.source === MODEL_SOURCE.ANNOUNCED &&
    model.free &&
    !x402?.state.policy?.autoRoutes &&
    x402?.state.policy?.model !== model.name;
  const unsupportedListing =
    model.source === MODEL_SOURCE.ANNOUNCED &&
    !models.some((item) => item.id === model.id);
  const pinnedPaid =
    usingX402 && !!model.offerId && !model.automatic && !model.free;
  const buyerModel = buyerModelFor(x402, model);
  const composerModel =
    usingX402 && !model.automatic && model.source !== MODEL_SOURCE.ANNOUNCED
      ? buyerModel
      : model;
  return {
    freeOnly,
    x402Ready: budgetReady(x402, model, freeOnly),
    freeListingMismatch,
    unsupportedListing,
    limitNotice:
      props.checking ||
      listingNotice({
        credit:
          !!welcomeCovered(funding) &&
          funding?.payer === x402?.state.policy?.payer,
        x402,
        model,
        confirmedPolicy,
        freeOnly,
        freeListingMismatch,
        unsupportedListing,
      }),
    pinnedPaid,
    channelPending: pinnedPaid && (loading || channelUnchecked(funding)),
    channelNotice: pinnedPaid
      ? loading
        ? 'Checking finalized channel status…'
        : composerChannelNotice(funding, x402)
      : undefined,
    buyerModel,
    composerModel,
    thinking: usingX402
      ? null
      : chatReasoningChoice(composerModel, props.reasoning),
  };
}
