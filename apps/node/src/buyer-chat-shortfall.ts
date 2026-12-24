import type { ChatTurnResult } from '@gyblos/buyer/chat-cli-turn';
import { SOLANA_NETWORK_CAIP2, SOLANA_NETWORKS } from '@gyblos/config/network';
import type { WalletBalanceShortfall } from '@gyblos/node/buyer-paid-error';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';

import { provenDecline } from './buyer-chat-stop';
import { EXIT } from './constants';

const USDC_DECIMALS = 6;
const USDC_SHOWN_DECIMALS = 2;
const MIN_PADDED_WIDTH = USDC_DECIMALS + 1;

export function usdcAmount(atomic: string): string {
  const padded = atomic.padStart(MIN_PADDED_WIDTH, '0');
  return `${padded.slice(0, -USDC_DECIMALS)}.${padded.slice(-USDC_DECIMALS, -USDC_DECIMALS + USDC_SHOWN_DECIMALS)}`;
}

export function networkLabel(network: string): string {
  const name = Object.values(SOLANA_NETWORKS).find(
    (entry) => SOLANA_NETWORK_CAIP2[entry] === network,
  );
  return name ?? network;
}

export function walletShortfallText(wallet: WalletBalanceShortfall): string {
  return `Not enough USDC to open a channel: need ${usdcAmount(wallet.required_atomic)} USDC, you have ${usdcAmount(wallet.balance_atomic)} USDC (${networkLabel(wallet.network)}).\nDeposit USDC to: ${wallet.deposit_address}\n`;
}

export function uncertainMessage(
  result: Pick<ChatTurnResult, 'code' | 'neverSent' | 'uncharged'>,
): string {
  if (result.neverSent)
    return 'The request was never sent; nothing was charged. No retry was made.\n';
  return provenDecline(result)
    ? ''
    : 'The request may have been sent. No retry was made. Check the buyer and reconcile any uncertain payment before continuing.\n';
}

export function walletExitCode(code: string | undefined): number | undefined {
  return code === PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE
    ? EXIT.buyerWalletShortfall
    : undefined;
}
