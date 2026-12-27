import { isSignature } from '@solana/kit';

import { DESKTOP_X402 } from './x402/constants';

const validSignatures = new Set<string>();

export function cachedX402Signature(value: string) {
  if (validSignatures.has(value)) return true;
  if (!isSignature(value)) return false;
  if (validSignatures.size >= DESKTOP_X402.MAX_RECORDS) {
    const oldest = validSignatures.values().next();
    if (!oldest.done) validSignatures.delete(oldest.value);
  }
  validSignatures.add(value);
  return true;
}
