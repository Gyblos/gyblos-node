import { readFile, writeFile } from 'node:fs/promises';

import { generateKeyPairSigner } from '@solana/kit';

import { DEVNET, PROTOCOL_FEE } from '@gyblos/config';
import {
  batchPoolChannelPaths,
  batchPoolPathsIn,
} from '@gyblos/config/home-payments';
import { openBatchBuyerPool } from '@gyblos/payments-upto/batch-session';
import type { PaymentSessionTerms } from '@gyblos/protocol/payment-session';

export const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';

export async function syntheticTerms(
  overrides: Partial<PaymentSessionTerms> = {},
) {
  const buyer = await generateKeyPairSigner();
  const seller = await generateKeyPairSigner();
  const feePayer = await generateKeyPairSigner();
  const treasury = await generateKeyPairSigner();
  const authorizer = await generateKeyPairSigner();
  return {
    buyer: buyer.address,
    buyerNodeId: '12'.repeat(32),
    owner: seller.address,
    sellerNodeId: 'ab'.repeat(32),
    network: DEVNET,
    mint: MINT,
    payTo: seller.address,
    feePayer: feePayer.address,
    authorizer: authorizer.address,
    treasury: treasury.address,
    protocolFeeBps: PROTOCOL_FEE.bps,
    depositAtomic: '1000',
    expiresAt: 1_900_000_000_000,
    withdrawDelaySeconds: 900,
    ...overrides,
  };
}

export async function poolIn(home: string, terms: PaymentSessionTerms) {
  const paths = batchPoolPathsIn({ GYBLOS_HOME: home });
  const pool = await openBatchBuyerPool({
    paths,
    totalDepositAtomic: '2000',
    now: () => 1_800_000_000_000,
    backend: async () => {
      throw new Error('no financial construction');
    },
  });
  try {
    await pool.allocate(terms);
  } finally {
    await pool.dispose();
  }
  return paths;
}

export async function journalHints(
  paths: ReturnType<typeof batchPoolPathsIn>,
  terms: PaymentSessionTerms,
  extraPending: Record<string, string> = {},
) {
  const channel = batchPoolChannelPaths(paths, terms.sellerNodeId);
  const state = JSON.parse(await readFile(channel.state, 'utf8')) as {
    hints?: unknown;
    pending: Record<string, string>;
  };
  state.hints = { blockhash: MINT, slot: '1', lastValidBlockHeight: '1' };
  for (const [key, value] of Object.entries(extraPending))
    state.pending[key] = value;
  await writeFile(channel.state, JSON.stringify(state));
}
