import { randomBytes } from 'node:crypto';

import { createSignableMessage } from '@solana/kit';

import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { P2P_ROLES, PROMO_CODE } from '@gyblos/protocol/constants';
import { signPromoCode } from '@gyblos/protocol/promo-code';
import type { Signer } from '@gyblos/protocol/signing';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { NODE_ERROR_CODES } from './constants';
import { NodeError } from './errors';
import { roleSigner } from './roles';

export const PROMO_BATCH = {
  VERSION: 1,
  MAX_COUNT: 1000,
  MAX_DAYS: 3650,
  MAX_BATCHES: 100,
  MAX_BYTES: 262144,
  MS_PER_DAY: 86_400_000,
  ID_BYTES: 8,
  MAX_DATE_MS: 8_640_000_000_000_000,
} as const;

export type PromoBatch = {
  id: string;
  owner: string;
  createdAt: number;
  expiresAt: number;
  discountBps: number;
  nonces: string[];
};
export type PromoMintOptions = {
  count: number;
  discountBps: number;
  days: number;
};
export type PromoBatchSummary = {
  batch: PromoBatch;
  redeemed: number;
};

export class PromoBatchError extends Error {}

function positive(value: unknown, max: number) {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= max
  );
}
function checkedOptions(options: PromoMintOptions): PromoMintOptions {
  if (
    !positive(options.count, PROMO_BATCH.MAX_COUNT) ||
    !positive(options.discountBps, PROMO_CODE.maxDiscountBps) ||
    !positive(options.days, PROMO_BATCH.MAX_DAYS)
  )
    throw new PromoBatchError(
      'Usage: gyblos seller promo mint <count> <discountBps> <days>',
    );
  return options;
}
function batchPath(environment: HomeEnvironment) {
  return rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoBatches,
  );
}
function unlockPath(environment: HomeEnvironment) {
  return rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoBatchesLock,
  );
}
function validNonce(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === PROMO_CODE.nonceBytes * 2 &&
    /^[0-9a-f]+$/u.test(value)
  );
}
function parseBatch(value: unknown): PromoBatch {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NodeError(NODE_ERROR_CODES.PROMO_BATCHES_UNAVAILABLE);
  const row = new Map(Object.entries(value));
  const id = row.get('id');
  const owner = row.get('owner');
  const createdAt = row.get('createdAt');
  const expiresAt = row.get('expiresAt');
  const discountBps = row.get('discountBps');
  const nonces = row.get('nonces');
  if (
    typeof id !== 'string' ||
    id === '' ||
    typeof owner !== 'string' ||
    owner === '' ||
    typeof createdAt !== 'number' ||
    typeof expiresAt !== 'number' ||
    !positive(createdAt, PROMO_BATCH.MAX_DATE_MS) ||
    !positive(expiresAt, PROMO_BATCH.MAX_DATE_MS) ||
    !positive(discountBps, PROMO_CODE.maxDiscountBps) ||
    !Array.isArray(nonces) ||
    !nonces.every(validNonce)
  )
    throw new NodeError(NODE_ERROR_CODES.PROMO_BATCHES_UNAVAILABLE);
  return {
    id,
    owner,
    createdAt,
    expiresAt,
    discountBps,
    nonces,
  };
}
function parseBatches(value: unknown): PromoBatch[] {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NodeError(NODE_ERROR_CODES.PROMO_BATCHES_UNAVAILABLE);
  const row = new Map(Object.entries(value));
  const batches = row.get('batches');
  if (row.get('version') !== PROMO_BATCH.VERSION || !Array.isArray(batches))
    throw new NodeError(NODE_ERROR_CODES.PROMO_BATCHES_UNAVAILABLE);
  return batches.map(parseBatch);
}

export async function readPromoBatches(
  environment: HomeEnvironment,
): Promise<PromoBatch[]> {
  let data: string | undefined;
  try {
    data = await readPrivateFile(batchPath(environment), PROMO_BATCH.MAX_BYTES);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new NodeError(NODE_ERROR_CODES.PROMO_BATCHES_UNAVAILABLE);
  }
  if (data === undefined) return [];
  try {
    return parseBatches(JSON.parse(data));
  } catch (error) {
    throw error instanceof NodeError
      ? error
      : new NodeError(NODE_ERROR_CODES.PROMO_BATCHES_UNAVAILABLE);
  }
}

export async function mintPromoBatch(
  environment: HomeEnvironment,
  options: PromoMintOptions,
): Promise<{ batch: PromoBatch; tokens: string[] }> {
  const checked = checkedOptions(options);
  const key = await roleSigner(P2P_ROLES.SELLER, 'owner', environment);
  const signer: Signer = async (bytes) => {
    const signatures = await key.signMessages([createSignableMessage(bytes)]);
    return signatures[0]![key.address]!;
  };
  const createdAt = Date.now();
  const expiresAt = createdAt + checked.days * PROMO_BATCH.MS_PER_DAY;
  const nonces = Array.from({ length: checked.count }, () =>
    randomBytes(PROMO_CODE.nonceBytes).toString('hex'),
  );
  const tokens: string[] = [];
  for (const nonce of nonces) {
    tokens.push(
      await signPromoCode(
        {
          version: PROMO_CODE.version,
          owner: key.address,
          nonce,
          expiresAt,
          discountBps: checked.discountBps,
        },
        signer,
      ),
    );
  }
  const batch: PromoBatch = {
    id: randomBytes(PROMO_BATCH.ID_BYTES).toString('hex'),
    owner: key.address,
    createdAt,
    expiresAt,
    discountBps: checked.discountBps,
    nonces,
  };
  const lock = await acquireProcessLock(unlockPath(environment));
  try {
    await lock.verify();
    const stored = await readPromoBatches(environment);
    const batches = [...stored, batch];
    const data = `${JSON.stringify({ version: PROMO_BATCH.VERSION, batches })}\n`;
    if (
      stored.length >= PROMO_BATCH.MAX_BATCHES ||
      Buffer.byteLength(data) > PROMO_BATCH.MAX_BYTES
    )
      throw new NodeError(NODE_ERROR_CODES.PROMO_BATCHES_LIMIT_REACHED);
    await writePrivateFile(batchPath(environment), data, PROMO_BATCH.MAX_BYTES);
  } finally {
    await lock.release();
  }
  return { batch, tokens };
}

export function summarizeBatches(
  batches: readonly PromoBatch[],
  redeemed: Readonly<Record<string, string>>,
): PromoBatchSummary[] {
  return batches.map((batch) => ({
    batch,
    redeemed: batch.nonces.filter((nonce) => Object.hasOwn(redeemed, nonce))
      .length,
  }));
}
