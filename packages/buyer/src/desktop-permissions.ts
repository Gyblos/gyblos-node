import type { BuyerSessionPermissionKey } from '@gyblos/node/buyer-session';
import { desktopOpening } from '@gyblos/node/desktop-opening';

import { sellerReplacementAuthorized } from './channel-eligibility';
import { dispatchSent } from './model-routes';
import type { BuyerSession, SessionState } from './session-manager';

export function selectionConfirmed(state: SessionState, requestId: string) {
  return state.selections.get(requestId)?.replacementConfirmed === true;
}
export function desktopPermissions(state: SessionState, paidAuto: boolean) {
  return {
    financialPermission(run) {
      const id = state.openingIntent?.getStore();
      return id ? desktopOpening(process.env).whileArmed(id, run) : run();
    },
    switchingAllowed: (requestId) =>
      sellerReplacementAuthorized(
        paidAuto,
        !!state.selections.get(requestId)?.permission,
        state.openingIntent?.getStore(),
      ),
    replacementAllowed: async (requestId) => {
      const intent = state.openingIntent?.getStore();
      return (
        selectionConfirmed(state, requestId) &&
        !!intent &&
        desktopOpening(process.env).armed(intent)
      );
    },
    onDeclined: async (askedAgain) => {
      const intent = state.openingIntent?.getStore();
      const opening = desktopOpening(process.env);
      if (intent) await opening[askedAgain ? 'rearm' : 'declined'](intent);
    },
    beforeInference: async (id, ref, executionDigest) => {
      const selected = state.selections.get(id);
      dispatchSent(selected?.dispatch);
      await selected?.permission?.bindExecution(id, executionDigest);
      const intent = state.openingIntent?.getStore();
      if (intent) await desktopOpening(process.env).consume(intent, ref);
    },
  } satisfies Pick<BuyerSession, BuyerSessionPermissionKey>;
}
