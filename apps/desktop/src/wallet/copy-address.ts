// Copies only the selected current public address; no arbitrary text or key access.
import { WALLET_STATUS } from './constants';
import type { WalletSummary } from './model';

export function copyPublicWalletAddress(
  current: WalletSummary,
  args: readonly unknown[],
  writeText: (text: string) => void,
): boolean {
  if (
    current.status !== WALLET_STATUS.READY ||
    !current.backupVerified ||
    !current.address ||
    args.length !== 1 ||
    args[0] !== current.address
  )
    return false;
  try {
    writeText(current.address);
    return true;
  } catch {
    return false;
  }
}
