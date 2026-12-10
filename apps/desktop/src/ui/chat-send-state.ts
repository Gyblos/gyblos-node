import {
  pinnedFundingNotice,
  type BuyerFunding,
  type ReplacementTerms,
} from '../funding/model';
import { chatBudgetReady, paidSellerLimitNotice } from '../x402-model';
import { modelArtwork } from './announced-models';
import { chatReasoningChoice, type ReasoningSelection } from './chat-reasoning';
import { MODEL_SOURCE } from './constants';
import type { ModelOption } from './model-types';
import type { X402View } from './useX402';

type Props = {
  x402?: X402View;
  model: ModelOption;
  models: readonly ModelOption[];
  confirmedPolicy?: string;
  replacement?: ReplacementTerms;
  funding: BuyerFunding | null;
  loading: boolean;
  reasoning: ReasoningSelection | null;
};

type Listing = {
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
    !x402.busy &&
    (freeOnly ||
      !x402.state.summary.active ||
      x402.state.summary.policy?.policyId === x402.state.policy.policyId)
  );
}

function listingNotice({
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
    ? 'Choose a seller in the model menu and confirm its prices before sending.'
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
                model.name,
              )
            : undefined;
}

function buyerModelFor(x402: X402View | undefined, model: ModelOption) {
  const buyerModel: ModelOption = {
    id: x402?.state.policy?.model ?? model.id,
    name:
      x402?.state.policy?.maxAtomic !== '0'
        ? 'Choose a seller'
        : (x402?.state.policy?.model ?? model.name),
    image: modelArtwork(x402?.state.policy?.model ?? model.id),
    free: x402?.state.policy?.maxAtomic === '0',
    input: 0,
    output: 0,
  };
  return buyerModel;
}

export function chatSendState(props: Props) {
  const {
    x402,
    model,
    models,
    confirmedPolicy,
    replacement,
    funding,
    loading,
  } = props;
  const usingX402 = !!x402;
  const freeOnly =
    model.source === MODEL_SOURCE.ANNOUNCED &&
    model.free &&
    x402?.state.policy?.maxAtomic !== '0';
  const freeListingMismatch =
    usingX402 &&
    model.source === MODEL_SOURCE.ANNOUNCED &&
    model.free &&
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
    limitNotice: listingNotice({
      x402,
      model,
      confirmedPolicy,
      freeOnly,
      freeListingMismatch,
      unsupportedListing,
    }),
    pinnedPaid,
    channelNotice: pinnedPaid
      ? loading
        ? 'Checking finalized channel status…'
        : pinnedFundingNotice(
            funding,
            x402?.state.policy,
            replacement,
            x402?.state.channels,
          )
      : undefined,
    buyerModel,
    composerModel,
    thinking: usingX402
      ? null
      : chatReasoningChoice(composerModel, props.reasoning),
  };
}
