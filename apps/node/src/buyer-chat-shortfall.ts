import type { WalletBalanceShortfall } from '@gyblos/node/buyer-paid-error';
import { PAID_BUYER_CODES } from '@gyblos/node/constants';

export const BUYER_CHAT_EXIT = { INSUFFICIENT_WALLET_BALANCE: 3 } as const;

const USDC_DECIMALS = 6;
const USDC_SHOWN_DECIMALS = 2;
const MIN_PADDED_WIDTH = USDC_DECIMALS + 1;

export function usdcAmount(atomic: string): string {
  const padded = atomic.padStart(MIN_PADDED_WIDTH, '0');
  return `${padded.slice(0, -USDC_DECIMALS)}.${padded.slice(-USDC_DECIMALS, -USDC_DECIMALS + USDC_SHOWN_DECIMALS)}`;
}

export function networkLabel(network: string): string {
  if (network.includes('mainnet')) return 'mainnet';
  if (network.includes('devnet')) return 'devnet';
  if (network.includes('testnet')) return 'testnet';
  return network;
}

export function walletShortfallText(wallet: WalletBalanceShortfall): string {
  return `Not enough USDC to open a channel: need ${usdcAmount(wallet.required_atomic)} USDC, you have ${usdcAmount(wallet.balance_atomic)} USDC (${networkLabel(wallet.network)}).\nDeposit USDC to: ${wallet.deposit_address}\n`;
}

export function shortfallJson(
  code: string,
  neverSent: boolean | undefined,
  wallet: WalletBalanceShortfall | undefined,
): string {
  return (
    JSON.stringify({
      code,
      ...(neverSent !== undefined ? { gyblos_never_sent: neverSent } : {}),
      ...(wallet ?? {}),
    }) + '\n'
  );
}

export function uncertainMessage(neverSent: boolean | undefined): string {
  return neverSent
    ? 'The request was never sent; nothing was charged. No retry was made.\n'
    : 'The request may have been sent. No retry was made. Check the buyer and reconcile any uncertain payment before continuing.\n';
}

export function walletExitCode(code: string | undefined): number | undefined {
  return code === PAID_BUYER_CODES.INSUFFICIENT_WALLET_BALANCE
    ? BUYER_CHAT_EXIT.INSUFFICIENT_WALLET_BALANCE
    : undefined;
}
