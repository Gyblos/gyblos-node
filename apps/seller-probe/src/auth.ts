import { SELLER_FAILURE_PHASES } from '@gyblos/buyer/constants';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

export function authRefused(
  failures: readonly Pick<SellerFailure, 'nodeId' | 'phase' | 'code'>[],
  nodeId: string,
  sessionLapsed: boolean,
) {
  return failures.some(
    (failure) =>
      failure.nodeId === nodeId &&
      failure.phase === SELLER_FAILURE_PHASES.QUOTE &&
      (failure.code === CONTROL_CODES.ACCESS_REQUIRED ||
        (sessionLapsed && failure.code === CONTROL_CODES.EXPIRED)),
  );
}
