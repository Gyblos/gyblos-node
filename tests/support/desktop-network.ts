import { DEVNET_USDC, SOLANA_NETWORKS } from '@gyblos/config/network';
import { readAnnouncements } from '@gyblos/desktop/network-catalog-reader';
import { createCatalogSession } from '@gyblos/desktop/network-catalog-session';
import type { X402Budget } from '@gyblos/desktop/x402-budget';
import { X402Client } from '@gyblos/desktop/x402-client';
import { buyerEnvironment } from '@gyblos/desktop/x402-managed';
import { buyerUsdcBalance } from '@gyblos/payments-upto/buyer-funding';

type Announcements = Parameters<typeof readAnnouncements>;
type Session = Parameters<typeof createCatalogSession>;

export function devnetClient(
  budget: X402Budget,
  request: typeof fetch = fetch,
) {
  return new X402Client(budget, request, SOLANA_NETWORKS.DEVNET);
}
export function devnetAnnouncements(
  ...[fetch, model, now, signal, ...rest]: [
    ...(Announcements extends [
      infer A,
      infer B,
      infer C,
      infer D,
      unknown,
      ...infer R,
    ]
      ? [A, B, C, D, ...R]
      : never),
  ]
) {
  return readAnnouncements(
    fetch,
    model,
    now,
    signal,
    SOLANA_NETWORKS.DEVNET,
    ...rest,
  );
}
export function devnetCatalogSession(
  fetch: Session[0],
  now: Session[1],
  signal: Session[2],
  sink?: Session[3],
) {
  return createCatalogSession(fetch, now, signal, sink, SOLANA_NETWORKS.DEVNET);
}
export function devnetUsdcBalance(
  payer: string,
  rpcUrl: string,
  fetcher?: Parameters<typeof buyerUsdcBalance>[3],
) {
  return buyerUsdcBalance(payer, rpcUrl, DEVNET_USDC, fetcher);
}
export function devnetEnvironment(
  home: string,
  relayToken: string | undefined,
  environment: Readonly<NodeJS.ProcessEnv>,
) {
  return buyerEnvironment(
    home,
    relayToken,
    environment,
    undefined,
    SOLANA_NETWORKS.DEVNET,
  );
}
