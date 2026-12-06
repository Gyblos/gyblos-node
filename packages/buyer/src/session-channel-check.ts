import { UnsentSellerChoiceError } from '@gyblos/node/buyer-session';
import { BUYER_PAYMENT_REVIEW } from '@gyblos/node/constants';
import { desktopOpening } from '@gyblos/node/desktop-opening';
import type { BuyerSessionPolicy } from '@gyblos/node/session-policy';
import { BUYER_KEY_CODES, buyerKeyFail } from '@gyblos/protocol/buyer-api-keys';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';

import {
  paidChannelEligibility,
  sellerReplacementAuthorized,
} from './channel-eligibility';
import {
  effectiveFundedChannelId,
  effectiveRenewalPolicy,
  openingGrantView,
  openingIntentAuthorized,
} from './opening-grant';
import { pinnedFallback } from './pinned-policy';
import type { Context, Options, SessionState } from './session-manager';
import * as retiring from './session-retirement';

export function pinnedOpeningHooks(
  policy: Pick<BuyerSessionPolicy, 'fundedChannelId'>,
  state: SessionState,
) {
  if (!policy.fundedChannelId) return {};
  return {
    resolveFundedChannel: () =>
      effectiveFundedChannelId(process.env, policy.fundedChannelId),
    openingGrant: async () =>
      openingGrantView(process.env, state.openingIntent?.getStore()),
    beginOpening: async () => {
      const intent = state.openingIntent?.getStore();
      return intent ? desktopOpening(process.env).begin(intent) : false;
    },
  };
}

export function checkSelectedChannel(
  context: Context,
  options: Options,
  state: SessionState,
) {
  const { config } = context.prepared;
  const observe = retiring.observe(state, options, context.role.rpcUrl);
  return async (
    quote: SignedOfferV2,
    signal: AbortSignal,
    intent = state.openingIntent?.getStore(),
    delegated = !!state.selections.get(quote.offer.requestId)?.permission,
  ) => {
    const view = intent
      ? await openingGrantView(process.env, intent)
      : undefined;
    const authorized = await sellerReplacementAuthorized(
      config.discovery?.paidAuto === true ||
        config.session?.automaticChannels !== false,
      delegated,
      intent,
      async (id) =>
        openingIntentAuthorized(process.env, id, {
          pin: await effectiveFundedChannelId(
            process.env,
            config.session?.fundedChannelId,
          ),
          nodeId: quote.offer.nodeId,
          owner: quote.offer.owner,
          maxAtomic: quote.offer.maxAtomic,
        }),
    );
    const result = await paidChannelEligibility(
      process.env,
      {
        ...quote.offer,
        payer: quote.offer.buyer,
        pinnedNodeId: pinnedFallback(config) ? undefined : config.pinnedNodeId,
        renewalPolicy: await effectiveRenewalPolicy(
          process.env,
          config.session,
        ),
        replacementAuthorized: authorized,
        grantArmed: intent !== undefined && authorized,
        ...(view?.grant && {
          replacementDepositAtomic: view.grant.depositAtomic,
        }),
        activeRequest: state.activeRequest,
      },
      options.channelClock ?? Date.now,
      observe,
      AbortSignal.any([
        signal,
        AbortSignal.timeout(BUYER_PAYMENT_REVIEW.deadlineMs),
      ]),
    );
    if (result.blocker === BUYER_KEY_CODES.REVIEW)
      return buyerKeyFail(result.blocker);
    if (result.blocker)
      throw new UnsentSellerChoiceError(result.blocker, quote.offer.nodeId);
  };
}
