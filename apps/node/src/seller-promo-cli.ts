import { writeSync } from 'node:fs';

import {
  SELLER_PROMO_COMMANDS,
  SELLER_PROMO_LIMITS,
} from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { readPromoRedemptions } from '@gyblos/node/promo-redemptions';
import {
  mintPromoBatch,
  PROMO_BATCH,
  PromoBatchError,
  readPromoBatches,
  summarizeBatches,
  type PromoMintOptions,
} from '@gyblos/node/seller-promo-batches';

import { EXIT } from './constants';

const USAGE = `Usage: gyblos seller promo ${SELLER_PROMO_COMMANDS.MINT} <count> <discountBps> <days>
       gyblos seller promo ${SELLER_PROMO_COMMANDS.LIST} [--json]

${SELLER_PROMO_COMMANDS.MINT} prints <count> signed codes, one per line: 10000 bps is 100% free, 500 is 5% off.
Codes are not stored, so copy them now. ${SELLER_PROMO_COMMANDS.LIST} shows each batch and how many codes it used.
`;

export function printTokens(tokens: readonly string[], fd = 1) {
  const bytes = Buffer.from(`${tokens.join('\n')}\n`);
  let written = 0;
  while (written < bytes.length) written += writeSync(fd, bytes, written);
}

function percent(discountBps: number) {
  return `${discountBps / SELLER_PROMO_LIMITS.BPS_PER_PERCENT}%`;
}

function mintArgs(args: readonly string[]): PromoMintOptions {
  if (args.length !== SELLER_PROMO_LIMITS.MINT_ARGUMENTS)
    throw new PromoBatchError(USAGE);
  const options = {
    count: Number(args[0]),
    discountBps: Number(args[1]),
    days: Number(args[2]),
  };
  if (
    !Number.isSafeInteger(options.count) ||
    !Number.isSafeInteger(options.discountBps) ||
    !Number.isSafeInteger(options.days)
  )
    throw new PromoBatchError(USAGE);
  return options;
}

async function mint(args: readonly string[]): Promise<number> {
  const options = mintArgs(args);
  const { batch, tokens } = await mintPromoBatch(process.env, options);
  try {
    printTokens(tokens);
  } catch {
    throw new PromoBatchError(
      'Could not write the codes to stdout. Mint a new batch and check the destination.',
    );
  }
  console.error(
    `Minted ${tokens.length} code(s) at ${percent(batch.discountBps)} off, valid until ${new Date(batch.expiresAt).toISOString()}.`,
  );
  return EXIT.ok;
}

async function list(args: readonly string[]): Promise<number> {
  if (
    args.length > 1 ||
    (args.length === 1 && args[0] !== SELLER_PROMO_LIMITS.JSON_FLAG)
  )
    throw new PromoBatchError(USAGE);
  const batches = await readPromoBatches(process.env);
  const summaries = summarizeBatches(
    batches,
    await readPromoRedemptions(process.env),
  );
  if (args[0] === SELLER_PROMO_LIMITS.JSON_FLAG) {
    console.log(
      JSON.stringify(
        summaries.map(({ batch, redeemed }) => ({
          id: batch.id,
          discountBps: batch.discountBps,
          createdAt: batch.createdAt,
          expiresAt: batch.expiresAt,
          count: batch.nonces.length,
          redeemed,
        })),
        null,
        2,
      ),
    );
    return EXIT.ok;
  }
  if (summaries.length === 0) console.log('No promo codes minted.');
  for (const { batch, redeemed } of summaries) {
    console.log(
      `${batch.id}  ${percent(batch.discountBps)} off  minted ${new Date(batch.createdAt).toISOString()}  expires ${new Date(batch.expiresAt).toISOString()}  ${redeemed}/${batch.nonces.length} redeemed`,
    );
  }
  return EXIT.ok;
}

export async function promoCommand(args: readonly string[]): Promise<number> {
  try {
    if (args[0] === SELLER_PROMO_COMMANDS.MINT)
      return await mint(args.slice(1));
    if (args[0] === SELLER_PROMO_COMMANDS.LIST)
      return await list(args.slice(1));
    throw new PromoBatchError(USAGE);
  } catch (error) {
    if (error instanceof PromoBatchError) console.error(error.message);
    else if (error instanceof NodeError) console.error(String(error.code));
    else console.error("Could not use this seller's promo codes.");
    return EXIT.failure;
  }
}
