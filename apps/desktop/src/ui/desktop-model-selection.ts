import { listingFitsBudget } from '@gyblos/core/seller-selection';
import type { NetworkCatalog } from '@gyblos/node/catalog-model';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import type { DesktopChannelList } from '../channels-model';
import {
  autoFundingAvailable,
  autoFundingNotice,
  knownShortRenewal,
  type BuyerFunding,
} from '../funding/model';
import { WALLET_STATUS, type WalletSummary } from '../wallet/model';
import { announcedModels, automaticOffersAvailable } from './announced-models';
import { readAutoFunding } from './buyer-funding-reads';
import { MODELS, UI_DIALOG, UI_VIEW } from './constants';
import type { CatalogModel } from './model-types';
import { ONBOARDING_MARKER, type OnboardingMarker } from './onboarding-state';
import {
  autoPickNotice,
  PICK_ACTION,
  type AutoRefusal,
  type PickAction,
  type PickNoticeKind,
} from './pick-notice';

type NetworkOffer = ReturnType<typeof announcedModels>[number];

function paidAutoEnabled(policy: BuyerApiPolicy | null) {
  return !!policy?.paidAuto && policy.maxAtomic !== '0';
}

export function deriveDesktopModels(
  snapshot: NetworkCatalog,
  searchResult: NetworkCatalog,
  policy: BuyerApiPolicy | null,
  now: number,
) {
  const networkModels = announcedModels(snapshot, now);
  const found = announcedModels(searchResult, now);
  const ids = new Set(networkModels.map((item) => item.id));
  networkModels.push(...found.filter((item) => !ids.has(item.id)));
  const paid = paidAutoEnabled(policy);
  const autoModels =
    policy?.autoRoutes
      ?.map((route) => route.modelId)
      .filter((name) => automaticOffersAvailable(name, networkModels, paid)) ??
    [];
  const chatModels = [MODELS[0], ...networkModels, ...MODELS.slice(1)];
  return { networkModels, autoModels, chatModels };
}

type ModelDecision = { clearPreparation: boolean } & (
  | { selection?: undefined; paidModel?: undefined }
  | { selection: { model: CatalogModel; toast: string }; paidModel?: undefined }
  | { selection?: undefined; paidModel: CatalogModel }
);

export function selectModelDecision(
  currentModel: CatalogModel,
  nextModel: CatalogModel,
): ModelDecision {
  const clearPreparation = nextModel.free;
  if (
    nextModel.id === currentModel.id &&
    (!nextModel.offerId || nextModel.free)
  )
    return { clearPreparation };
  if (!nextModel.free) return { clearPreparation, paidModel: nextModel };
  return {
    clearPreparation,
    selection: { model: nextModel, toast: nextModel.name + ' selected' },
  };
}

type NoticeAction =
  | { retry: string }
  | { view: typeof UI_VIEW.PAYMENTS; dialog?: typeof UI_DIALOG.ADD_FUNDS }
  | { view: typeof UI_VIEW.MODELS; sellersOf: string };

export function resolveAutoNoticeAction(
  action: PickAction,
  name: string,
): NoticeAction {
  if (action === PICK_ACTION.RETRY) return { retry: name };
  if (action === PICK_ACTION.FUNDS)
    return { view: UI_VIEW.PAYMENTS, dialog: UI_DIALOG.ADD_FUNDS };
  if (action === PICK_ACTION.BILLING) return { view: UI_VIEW.PAYMENTS };
  return { view: UI_VIEW.MODELS, sellersOf: name };
}

type AutoResult =
  | { notice: { kind: PickNoticeKind; name: string } }
  | {
      toast: string;
      view?: typeof UI_VIEW.PAYMENTS;
      dialog?: typeof UI_DIALOG.ADD_FUNDS;
    }
  | { model: CatalogModel; policyId: string; toast: string };

type ChannelReader = () => Promise<DesktopChannelList | null>;
type CurrentAttempt = () => boolean;
type CommitAutoResult = (result: AutoResult) => void;

function selectedAutoModel(
  name: string,
  listing: NetworkOffer,
  paid: boolean,
  policyId: string,
): AutoResult {
  return {
    model: {
      id: 'auto/' + name,
      automatic: true,
      name,
      family: 'Auto',
      context: listing.context,
      category: listing.category,
      providers: listing.providers,
      input: 0,
      output: 0,
      free: !paid,
    },
    policyId,
    toast: name + ', Auto selected',
  };
}

export async function resolveAutoRefusal({
  name,
  refusal,
  channels,
  isCurrent,
  commit,
}: {
  name: string;
  refusal: AutoRefusal;
  channels: ChannelReader;
  isCurrent: CurrentAttempt;
  commit: CommitAutoResult;
}) {
  const kind = await autoPickNotice(refusal, channels);
  if (!isCurrent()) return;
  if (kind) return commit({ notice: { kind, name } });
  const { available, partial } = refusal;
  commit({
    toast: autoFundingNotice(available, partial),
    ...(!partial && { view: UI_VIEW.PAYMENTS }),
    ...(!partial && available === false && { dialog: UI_DIALOG.ADD_FUNDS }),
  });
}

export async function runAutoModelSelection({
  name,
  policy,
  networkModels,
  startAttempt,
  autoListings,
  balance,
  channels,
  notify,
  commit,
}: {
  name: string;
  policy: BuyerApiPolicy | null;
  networkModels: readonly NetworkOffer[];
  startAttempt: () => CurrentAttempt;
  autoListings: (
    name: string,
    offers: NetworkOffer[],
  ) => Promise<{ offers: NetworkOffer[]; partial: boolean }>;
  balance: (id: string) => Promise<BuyerFunding | null>;
  channels: ChannelReader;
  notify: (toast: string) => void;
  commit: CommitAutoResult;
}) {
  if (!policy?.autoRoutes?.some((route) => route.modelId === name)) return;
  let offers = networkModels.filter((item) => item.name === name);
  const listing = offers[0];
  if (!listing) return;
  const isCurrent = startAttempt();
  const paid = paidAutoEnabled(policy);
  const payableOnly = !paid && offers.some((item) => !item.free);
  if (!automaticOffersAvailable(name, offers, paid))
    return commit(
      payableOnly
        ? {
            toast: 'Only paid offers are listed. Enable paid Auto in Billing.',
            view: UI_VIEW.PAYMENTS,
          }
        : { toast: 'No free offers are listed for this model.' },
    );

  let partial = false;
  if (paid && !offers.some((item) => item.free)) {
    notify('Checking seller listings…');
    const current = await autoListings(name, offers);
    if (!isCurrent()) return;
    offers = current.offers;
    partial = current.partial;
  }
  if (!offers.some((item) => item.free)) {
    const eligible = offers.filter(
      (item) =>
        policy.autoPrices &&
        listingFitsBudget(item.prices, policy.autoPrices, policy.maxAtomic),
    );
    if (!eligible.length)
      return commit({
        toast: partial
          ? 'The catalog is partial. No verified seller in these results fits your Auto rates. Try again.'
          : 'No listed seller fits your Auto rates and response limit. Review Billing.',
      });
    notify('Checking channel funds…');
    const funding = await readAutoFunding(eligible, balance, isCurrent);
    if (!isCurrent()) return;
    const available = autoFundingAvailable(policy, funding);
    if (
      available !== true &&
      (available !== false || partial || knownShortRenewal(funding))
    )
      return resolveAutoRefusal({
        name,
        refusal: { policy, observations: funding, available, partial },
        channels,
        isCurrent,
        commit,
      });
  }
  commit(selectedAutoModel(name, listing, paid, policy.policyId));
}

export function shouldRefreshBuyerForWallet(status: WalletSummary['status']) {
  return status === WALLET_STATUS.READY;
}

export function shouldPersistVerifiedOnboarding(
  onboarding: boolean,
  marker: OnboardingMarker | null | undefined,
  verifiedWallet: boolean,
) {
  return (
    !onboarding &&
    marker !== undefined &&
    verifiedWallet &&
    marker !== ONBOARDING_MARKER.VERIFIED
  );
}
