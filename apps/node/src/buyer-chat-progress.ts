import { UNITS } from '@gyblos/config';
import type { OpeningProgress } from '@gyblos/node/batch-buyer';

export function openingProgressLine(progress: OpeningProgress) {
  const seconds = Math.floor(progress.elapsedMs / UNITS.millisecondsPerSecond);
  return `Preparing payment, phase ${progress.phase}, ${seconds} s elapsed. Your question is sent only if the channel is ready while the price quote is still valid.\n`;
}
