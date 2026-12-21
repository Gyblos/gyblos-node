import { SELLER_FAILURE_PHASES } from '@gyblos/buyer/constants';
import type { SellerFailure } from '@gyblos/buyer/seller-failures';
import { CONTROL_CODES } from '@gyblos/protocol/constants';

const AUTH_CODES: readonly SellerFailure['code'][] = [
  CONTROL_CODES.ACCESS_REQUIRED,
  CONTROL_CODES.EXPIRED,
];

export function authRefused(
  failures: readonly Pick<SellerFailure, 'nodeId' | 'phase' | 'code'>[],
  nodeId: string,
) {
  return failures.some(
    (failure) =>
      failure.nodeId === nodeId &&
      failure.phase === SELLER_FAILURE_PHASES.QUOTE &&
      AUTH_CODES.includes(failure.code),
  );
}
