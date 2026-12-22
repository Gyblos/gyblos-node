import { writeSync } from 'node:fs';

import { NodeError } from '@gyblos/node/errors';
import { readPromoRedemptions } from '@gyblos/node/promo-redemptions';
import {
  mintPromoBatch,
  PromoBatchError,
  readPromoBatches,
  summarizeBatches,
  type PromoMintOptions,
} from '@gyblos/node/seller-promo-batches';
import { PrivateFileError } from '@gyblos/runtime/private-file';

import { CLI_FAILURE_CODES } from './cli-constants';
import type { CliContext } from './cli-context';
import { failureEntry, PROMO_BATCH_ERRORS } from './cli-failure';
import { jsonFailure, jsonRequested, jsonSuccess } from './cli-json';
import { EXIT, SELLER_PROMO_COMMANDS, SELLER_PROMO_LIMITS } from './constants';
import { homeEnvironmentOf, sellerIdentity } from './seller-home';

const USAGE = `Usage: gyblos seller promo ${SELLER_PROMO_COMMANDS.MINT} <count> <discountBps> <days>
       gyblos seller promo ${SELLER_PROMO_COMMANDS.LIST} [--json]

${SELLER_PROMO_COMMANDS.MINT} prints <count> signed codes, one per line: 10000 bps is 100% free, 500 is 5% off.
Codes are not stored, so copy them now. ${SELLER_PROMO_COMMANDS.LIST} shows each batch and how many codes it used.
`;

const PAUSE = new Int32Array(
  new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
);

export function writeStdout(text: string) {
  const bytes = Buffer.from(text);
  let written = 0;
  while (written < bytes.length) {
    try {
      written += writeSync(1, bytes, written);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EAGAIN') throw error;
      Atomics.wait(PAUSE, 0, 0, 2);
    }
  }
  return Promise.resolve();
}

function percent(discountBps: number) {
  return `${discountBps / SELLER_PROMO_LIMITS.BPS_PER_PERCENT}%`;
}

function mintArgs(args: readonly string[]): PromoMintOptions {
  if (args.length !== SELLER_PROMO_LIMITS.MINT_ARGUMENTS)
    throw new PromoBatchError();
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
    throw new PromoBatchError();
  return options;
}

async function mint(args: readonly string[], context: CliContext) {
  const options = mintArgs(args);
  const output = { ...context, cwd: context.cwd ?? process.cwd() };
  if (!(await sellerIdentity(homeEnvironmentOf(output), output)))
    return EXIT.failure;
  const { batch, tokens } = await mintPromoBatch(context.env, options);
  try {
    await (context.writeAll ?? context.stdout)(`${tokens.join('\n')}\n`);
  } catch {
    throw new PromoBatchError('Could not write the codes to stdout.');
  }
  context.stderr(
    `Minted ${tokens.length} code(s) at ${percent(batch.discountBps)} off, valid until ${new Date(batch.expiresAt).toISOString()}.\n`,
  );
  return EXIT.ok;
}

async function list(args: readonly string[], context: CliContext) {
  if (
    args.length > 1 ||
    (args.length === 1 && args[0] !== SELLER_PROMO_LIMITS.JSON_FLAG)
  )
    throw new PromoBatchError();
  const summaries = summarizeBatches(
    await readPromoBatches(context.env),
    await readPromoRedemptions(context.env),
  );
  if (args[0] === SELLER_PROMO_LIMITS.JSON_FLAG) {
    const rows = summaries.map(({ batch, redeemed }) => ({
      id: batch.id,
      discountBps: batch.discountBps,
      createdAt: batch.createdAt,
      expiresAt: batch.expiresAt,
      count: batch.nonces.length,
      redeemed,
    }));
    return jsonSuccess({ stdout: context.stdout }, rows);
  }
  if (summaries.length === 0) context.stdout('No promo codes minted.\n');
  for (const { batch, redeemed } of summaries)
    context.stdout(
      `${batch.id}  ${percent(batch.discountBps)} off  minted ${new Date(batch.createdAt).toISOString()}  expires ${new Date(batch.expiresAt).toISOString()}  ${redeemed}/${batch.nonces.length} redeemed\n`,
    );
  return EXIT.ok;
}

function promoFailure(context: CliContext, error: unknown): number {
  const output = { stdout: context.stdout };
  if (error instanceof PromoBatchError)
    return jsonFailure(
      output,
      CLI_FAILURE_CODES.USAGE,
      error.message === ''
        ? 'the command line was not understood'
        : error.message,
      EXIT.failure,
      { code: PROMO_BATCH_ERRORS.USAGE, usage: USAGE },
    );
  if (error instanceof NodeError || error instanceof PrivateFileError)
    return jsonFailure(
      output,
      failureEntry(error.code),
      'the promo batches could not be read.',
      EXIT.failure,
      { code: error.code },
    );
  return jsonFailure(
    output,
    CLI_FAILURE_CODES.UNEXPECTED,
    'Could not use the seller promo codes.',
    EXIT.failure,
  );
}

export async function promoCommand(
  args: readonly string[],
  context: CliContext,
): Promise<number> {
  const json = jsonRequested(args.slice(1));
  try {
    if (args[0] === SELLER_PROMO_COMMANDS.MINT)
      return await mint(args.slice(1), context);
    if (args[0] === SELLER_PROMO_COMMANDS.LIST)
      return await list(args.slice(1), context);
    throw new PromoBatchError();
  } catch (error) {
    if (json) return promoFailure(context, error);
    if (error instanceof PromoBatchError)
      context.stderr(error.message === '' ? USAGE : `${error.message}\n`);
    else if (error instanceof NodeError) context.stderr(`${error.code}\n`);
    else if (error instanceof PrivateFileError)
      context.stderr(`${error.code}\n`);
    else context.stderr('Could not use the seller promo codes.\n');
    return EXIT.failure;
  }
}
