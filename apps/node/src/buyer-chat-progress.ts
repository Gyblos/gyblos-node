import { UNITS } from '@gyblos/config';
import type { OpeningProgress } from '@gyblos/node/batch-buyer';

export function openingProgressLine(progress: OpeningProgress) {
  const seconds = Math.floor(progress.elapsedMs / UNITS.millisecondsPerSecond);
  return `Preparing payment, phase ${progress.phase}, ${seconds} s elapsed. Your question is sent when the channel is ready.\n`;
}
