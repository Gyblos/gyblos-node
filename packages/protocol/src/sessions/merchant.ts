import { canonicalJson } from '../canonical';
import type { TokenPricesV2 } from '../control-types';
import { signingBytes } from '../signing';
import { MERCHANT_DOMAINS } from './constants';

interface Purchase {
  requestId: string;
  seller: string;
  prices: TokenPricesV2;
  chat: Readonly<Record<string, unknown>>;
  maxAtomic: string;
}

export function merchantLineBytes(
  offer: unknown,
  { requestId, seller, prices, chat, maxAtomic }: Purchase,
) {
  const line = JSON.stringify({ requestId, seller, prices, chat, maxAtomic });
  return new TextEncoder().encode(
    MERCHANT_DOMAINS.line + canonicalJson(offer) + '\n' + line,
  );
}
export function merchantBatchBytes(manifest: unknown) {
  return signingBytes(MERCHANT_DOMAINS.batch, manifest);
}
