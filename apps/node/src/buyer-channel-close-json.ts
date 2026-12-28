import type { SettledAmounts } from '@gyblos/protocol/payment-session';

import { withdrawEntry } from './buyer-withdraw-paid';
import { jsonFailure, jsonSuccess } from './cli-json';
import { BUYER_CHANNELS_COMMANDS } from './constants';

export interface CloseReport {
  seller?: string;
  outcome?: string;
  settlement?: SettledAmounts;
  returnsAtomic?: string;
  retryAfterSeconds?: number | null;
}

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
