import { BUYER_SIDECAR } from './constants';

export function parseSellerWait(value: unknown, id: string) {
  return value &&
    typeof value === 'object' &&
    'kind' in value &&
    value.kind === BUYER_SIDECAR.SELLER_WAIT &&
    'id' in value &&
    value.id === id &&
    'busy' in value &&
    typeof value.busy === 'boolean'
    ? value.busy
    : undefined;
}
