import { atomicToUsdc } from '@gyblos/node/node-config-price';
import {
  SESSION_REFUND_TEXT,
  type SettledAmounts,
} from '@gyblos/protocol/payment-session';

import { withdrawEntry } from './buyer-withdraw-paid';
import { jsonFailure, jsonSuccess } from './cli-json';
import { BUYER_CHANNELS_COMMANDS } from './constants';

export interface CloseReport {
  seller?: string;
  outcome?: string;
  settlement?: SettledAmounts;
  returnsAtomic?: string | null;
  retryAfterSeconds?: number | null;
}

export const usdc = (atomic: string) => atomicToUsdc(BigInt(atomic));
export const unknownRefund = (spentAtomic: string, lost?: boolean) =>
  `Spent: ${usdc(spentAtomic)} USDC\n${lost ? SESSION_REFUND_TEXT.LOST : SESSION_REFUND_TEXT.NOT_SHOWN}\n`;
export const closedText = ({
  chargedAtomic,
  refundedAtomic,
  refundLost,
}: SettledAmounts) =>
  refundedAtomic === null
    ? unknownRefund(chargedAtomic, refundLost)
    : `Spent: ${usdc(chargedAtomic)} USDC (paid to the seller)\nReturned to the wallet: ${usdc(refundedAtomic)} USDC (final on chain)\n`;
export const withdrawnText = ({
  chargedAtomic,
  refundedAtomic,
  refundLost,
}: SettledAmounts) =>
  refundedAtomic === null
    ? unknownRefund(chargedAtomic, refundLost)
    : `Returned to the wallet: ${usdc(refundedAtomic)} USDC; the seller received ${usdc(chargedAtomic)} USDC.\n`;

export function closeFailure(
  output: { stdout: (text: string) => void },
  code: string,
  message: string,
  exit: number,
  report: CloseReport,
) {
  jsonFailure(output, withdrawEntry(code), message.trim(), exit, {
    code,
    seller: report.seller ?? null,
  });
  return exit;
}

export function closeSuccess(
  output: { stdout: (text: string) => void },
  report: CloseReport,
  exit: number | undefined,
) {
  jsonSuccess(output, {
    command: BUYER_CHANNELS_COMMANDS.CLOSE,
    seller: report.seller ?? null,
    outcome: report.outcome ?? null,
    settlement: report.settlement ?? null,
    returnsAtomic: report.returnsAtomic ?? null,
    retryAfterSeconds: report.retryAfterSeconds ?? null,
  });
  return exit;
}
