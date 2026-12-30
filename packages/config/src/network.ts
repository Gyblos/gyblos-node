// Devnet chain facts: genesis, program and mint addresses, RPC URL and Iroh relays.
import { ENVIRONMENT_SWITCH, NODE_ENVIRONMENT } from './environment';

export const DEVNET = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' as const;

export const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

export const SOLANA_NETWORKS = {
  DEVNET: 'devnet',
  MAINNET: 'mainnet',
} as const;
export type SolanaNetwork =
  (typeof SOLANA_NETWORKS)[keyof typeof SOLANA_NETWORKS];

export const CHANNEL_PROGRAM = 'CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX';

export const DEVNET_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

export const COMMITMENT = 'confirmed' as const;

export const FINALIZED_COMMITMENT = 'finalized' as const;

export const SVM_TRANSACTION_VERSION = 0 as const;

export const DEVNET_RPC_URL = 'https://api.devnet.solana.com';

export const MAINNET = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp' as const;

export const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';

export const MAINNET_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

export const MAINNET_RPC_URL = 'https://api.mainnet-beta.solana.com';

export const SOLANA_NETWORK_CAIP2 = {
  [SOLANA_NETWORKS.DEVNET]: DEVNET,
  [SOLANA_NETWORKS.MAINNET]: MAINNET,
} as const satisfies Record<SolanaNetwork, string>;

export const SOLANA_PINNED_PRICE_MINTS = {
  [SOLANA_NETWORKS.DEVNET]: [],
  [SOLANA_NETWORKS.MAINNET]: [MAINNET_USDC],
} as const satisfies Record<SolanaNetwork, readonly string[]>;

export function usdcNetwork(policy: {
  network: string;
  mint: string;
}): SolanaNetwork | null {
  if (policy.network === DEVNET && policy.mint === DEVNET_USDC)
    return SOLANA_NETWORKS.DEVNET;
  if (policy.network === MAINNET && policy.mint === MAINNET_USDC)
    return SOLANA_NETWORKS.MAINNET;
  return null;
}

export const MAINNET_TREASURY_OWNER =
  'Cs2zdfUNonRdRGsiZUQQLdTxzxVvJZmgiX2mpLYKuEqP';

export const IROH_RELAYS = {
  urls: ['https://na1.relay.gyblos.com/', 'https://na2.relay.gyblos.tech/'],
  quicPort: 7842,
  // Exact hostnames that may receive GYBLOS_RELAY_TOKEN; no suffix matching.
  ownedHosts: ['na1.relay.gyblos.com', 'na2.relay.gyblos.tech'],
} as const;

export const BUYER_RELAY_ONLY_ENV = 'GYBLOS_BUYER_RELAY_ONLY' as const;
export const BUYER_TRANSPORT_ENV = 'GYBLOS_BUYER_TRANSPORT' as const;
export const BUYER_TRANSPORT = {
  AUTO: 'auto',
  HTTPS: 'https',
  IROH: 'iroh',
} as const;
export type BuyerTransport =
  (typeof BUYER_TRANSPORT)[keyof typeof BUYER_TRANSPORT];

export function discoveryFeed({ transport }: { transport?: BuyerTransport }) {
  if (transport === BUYER_TRANSPORT.AUTO) return { auto: true };
  if (transport === BUYER_TRANSPORT.HTTPS) return { https: true };
  return {};
}

export function buyerTransport(
  environment: Readonly<Record<string, string | undefined>>,
): BuyerTransport {
  const mode = environment[BUYER_TRANSPORT_ENV] ?? BUYER_TRANSPORT.AUTO;
  const relayOnly = environment[BUYER_RELAY_ONLY_ENV] === ENVIRONMENT_SWITCH.on;
  if (mode === BUYER_TRANSPORT.AUTO || mode === BUYER_TRANSPORT.IROH)
    return relayOnly ? BUYER_TRANSPORT.IROH : mode;
  if (
    mode === BUYER_TRANSPORT.HTTPS &&
    !relayOnly &&
    environment[NODE_ENVIRONMENT.irohBind] === undefined &&
    environment[NODE_ENVIRONMENT.irohExternalAddress] === undefined
  )
    return mode;
  throw new Error(BUYER_TRANSPORT_ENV);
}

// The x402 payment-channels program's own devnet treasury: it receives escrow surplus. Never Gyblos's
// fee treasury.
export const DEVNET_TREASURY_OWNER =
  '4zTeC5mVqWLruDexgU2mV66p9t5vCA9JyiZqdGDUspap';

export const DEVNET_GYBLOS_TREASURY =
  '4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy';

export const MAINNET_GYBLOS_TREASURY =
  '4Ui1dfvqbFx9CtjXNcKajHdr7aKT1nbYRiYjB1s7umNy';

// The surcharge is added to seller net prices. For the devnet beta only, collection uses the
// protocol's rounded split: each payout is floored and residual goes to the payment program treasury.
// Exact 4% collection remains unmet before mainnet; changing the surcharge means changing bps here.
export const PROTOCOL_FEE = {
  // 4% (founder, 2026-11-10; was 3%).
  bps: 400,
} as const;
