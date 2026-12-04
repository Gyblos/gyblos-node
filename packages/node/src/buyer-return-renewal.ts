import type { BatchStoredSession } from '@gyblos/payments-upto/batch-session';
import type { SignedOfferV2 } from '@gyblos/protocol/control-types';
import { SESSION_CODES, sessionFail } from '@gyblos/protocol/payment-session';
import type { BatchDestination } from '@gyblos/transport-iroh/batch-client';

import {
  prepareNewChannel,
  UnsentSellerChoiceError,
  verifyOpeningQuote,
  type StartChannelWork,
} from './buyer-channel-prepare';
import type { State } from './buyer-session';
import { cappedPolicy, pinnedOpeningGrant } from './buyer-session-renewal';
import { getBackend } from './session-backend';
import { replacementTerms, spendingAuthority } from './session-policy';

export async function renewReturnedChannel<Remote extends BatchDestination>(
  state: State<Remote>,
  quote: SignedOfferV2,
  stored: BatchStoredSession,
  signal: AbortSignal,
  start: StartChannelWork,
  extended: boolean,
) {
  const options = state.options;
  const grant = await pinnedOpeningGrant(options, quote);
  const policy = grant ? cappedPolicy(options.policy, grant) : options.policy;
  const replacement = replacementTerms(
    policy,
    options.now,
    quote,
    stored.priorSpentAtomic,
  )('0');
  await verifyOpeningQuote(options, quote, replacement);
  const switching =
    stored.terms.sellerNodeId !== replacement.sellerNodeId &&
    (await options.switchingAllowed?.(quote.offer.requestId));
  if (extended)
    await start(() =>
      prepareNewChannel(options, quote, replacement, signal, true),
    );
  const backend = await getBackend(state, signal, start);
  const renew = backend.renew?.bind(backend);
  if (!renew) return sessionFail(SESSION_CODES.CLOSED);
  if (grant && !(await options.beginOpening?.(quote.offer.requestId)))
    throw new UnsentSellerChoiceError(
      SESSION_CODES.STATUS_UNKNOWN,
      quote.offer.nodeId,
    );
  await start(() =>
    renew(
      stored.snapshot.channelId,
      replacement,
      spendingAuthority(policy),
      switching,
    ),
  );
}
