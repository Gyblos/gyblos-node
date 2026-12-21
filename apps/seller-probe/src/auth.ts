import type { SellerFailure } from '@gyblos/buyer/seller-failures';

export function authRefused(
  failures: readonly Pick<SellerFailure, 'nodeId' | 'phase' | 'code'>[],
  nodeId: string,
) {
  return false;
}
