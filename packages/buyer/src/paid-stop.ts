import {
  DeclinedChannelRequest,
  DeclinedExpiredQuote,
  type BuyerStopping,
} from '@gyblos/node/batch-buyer';
import { UnsentSellerBusyError } from '@gyblos/node/buyer-routing';
import { SESSION_VERDICTS } from '@gyblos/node/constants';
import type { SessionApproval } from '@gyblos/node/session-accounting';

import { channelRecharger } from './channel-recharge';
import type { ChatPayment } from './free-sse';
import type { ChatRequestDispatch } from './model-routes';
import type { SelectionEntry, SessionState } from './session-manager';

export interface TurnPorts {
  dispatch?: ChatRequestDispatch;
  stopping?: BuyerStopping;
  stop?: () => boolean;
}

export function stoppableTurn(current: AbortSignal) {
  const work = new AbortController();
  const halt = new AbortController();
  let dispatched = false;
  const cancel = () => (dispatched ? halt : work).abort(current.reason);
  current.addEventListener('abort', cancel, { once: true });
  if (current.aborted) cancel();
  return {
    work: work.signal,
    stopping: {
      halt: halt.signal,
      cut: () => work.abort(halt.signal.reason),
    },
    stop() {
      if (dispatched) halt.abort();
      return dispatched;
    },
    dispatched() {
      dispatched = true;
    },
    refused(
      error: unknown,
      nodeId: string,
      dispatch: ChatRequestDispatch | undefined,
    ) {
      const busy = error instanceof UnsentSellerBusyError;
      if (dispatch && (busy || error instanceof DeclinedChannelRequest))
        dispatch.refused = true;
      return halt.signal.aborted &&
        (busy || error instanceof DeclinedExpiredQuote)
        ? new DeclinedChannelRequest(nodeId)
        : error;
    },
    close({ selections, sending }: SessionState, id: string) {
      selections.delete(id);
      sending.delete(id);
      current.removeEventListener('abort', cancel);
    },
  };
}

export const stopAnswers =
  ({ selections }: Pick<SessionState, 'selections'>) =>
  () =>
    [...selections.values()].map((turn) => turn.stop?.()).includes(true);

export const selectionPorts = ({
  selections,
}: Pick<SessionState, 'selections'>) => ({
  unsentRelease: (id: string) => selections.get(id)?.permission?.releaseUnsent,
  credentialId: (id: string) => selections.get(id)?.permission?.keyId,
  stopping: (id: string) => selections.get(id)?.stopping,
});

export const waitingPorts = ({
  selections,
}: {
  selections: ReadonlyMap<
    string,
    Pick<SelectionEntry, 'dispatch' | 'progress'>
  >;
}) => ({
  askedAt: (id: string) => selections.get(id)?.dispatch?.askedAt,
  recharger: channelRecharger,
  onWaited: (id: string) => selections.get(id)?.progress?.(),
});

export const approvedPayment = (
  maxAtomic: string,
  approval: SessionApproval,
): ChatPayment => ({
  verdict: SESSION_VERDICTS.APPROVED,
  maxAtomic,
  expectedAtomic: approval.approvedAtomic,
  chargedAtomic: null,
  sellerAtomic: null,
  feeAtomic: null,
  refundedAtomic: null,
  recorded: true,
  session: approval,
});
