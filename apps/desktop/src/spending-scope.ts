import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

export function spendingScope({
  network,
  mint,
  payer,
}: Pick<BuyerApiPolicy, 'network' | 'mint' | 'payer'>) {
  return [network, mint, payer].join('/');
}
