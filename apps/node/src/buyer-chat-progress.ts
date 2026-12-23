import { chatErrorReason } from '@gyblos/buyer/chat-error-reason';
import { UNITS } from '@gyblos/config';
import type { OpeningProgress } from '@gyblos/node/batch-buyer';
import { PAID_EXECUTION_CODES } from '@gyblos/protocol/paid/constants';

export const SELLER_BUSY_LINE = `${chatErrorReason(PAID_EXECUTION_CODES.BUSY)}\n`;

export function openingProgressLine(progress: OpeningProgress) {
  const seconds = Math.floor(progress.elapsedMs / UNITS.millisecondsPerSecond);
  return `Preparing payment, phase ${progress.phase}, ${seconds} s elapsed. Your question is sent when the channel is ready, while the price quote is still valid. If the price quote expires after the deposit, the same seller is asked for a new one; the question is not sent if its price rose.\n`;
}
