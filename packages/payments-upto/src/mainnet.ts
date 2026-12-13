import { SOLANA_MAINNET_CAIP2, USDC_MAINNET_ADDRESS } from '@x402/svm';

import { isMainnetPilotDepositAllowed } from '@gyblos/core/mainnet-pilot';
import {
  SESSION_CODES,
  sessionFail,
  type PaymentSessionTerms,
} from '@gyblos/protocol/payment-session';

export function assertMainnetPilotSession(
  terms: Pick<PaymentSessionTerms, 'network' | 'mint' | 'depositAtomic'>,
): void {
  if (terms.network !== SOLANA_MAINNET_CAIP2) return;
  if (terms.mint !== USDC_MAINNET_ADDRESS) sessionFail(SESSION_CODES.BINDING);
  if (!isMainnetPilotDepositAllowed(terms.depositAtomic))
    sessionFail(SESSION_CODES.LIMIT);
}
