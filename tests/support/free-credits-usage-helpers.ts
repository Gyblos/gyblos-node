import { CREDIT_MODELS } from '@gyblos/free-credits/constants';
import {
  parseFreeCreditToken,
  signFreeCreditMessage,
} from '@gyblos/protocol/free-credit';

import {
  buyer,
  claimGrant,
  fixture,
  seller,
  type CreditsFixture,
} from './free-credits-fixture';

export const USE_A = '0102030405060708090a0b0c0d0e0f10';
export const USE_B = '1112131415161718191a1b1c1d1e1f20';
export const USE_C = '2122232425262728292a2b2c2d2e2f30';
export const BUDGET = 5_000_000;

function grantIdOf(grant: string): string {
  return parseFreeCreditToken(grant).payload.grantId;
}

export async function reserveBody(
  grant: string,
  options: {
    useId?: string;
    maxUsdMicros?: number;
    modelId?: string;
    input?: number;
    cachedInput?: number;
    output?: number;
    seller?: { address: string };
    buyerKey?: typeof buyer;
    sellerKey?: typeof seller;
  } = {},
) {
  const use = {
    grantId: grantIdOf(grant),
    useId: options.useId ?? USE_A,
    seller: (options.seller ?? seller).address,
    modelId: options.modelId ?? CREDIT_MODELS.QWEN3_8_FLASH,
    inputUsdMicrosPerMillion: options.input ?? 1000000,
    outputUsdMicrosPerMillion: options.output ?? 1000000,
    ...(options.cachedInput !== undefined && {
      cachedInputUsdMicrosPerMillion: options.cachedInput,
    }),
    maxUsdMicros: options.maxUsdMicros ?? 4096,
  };
  return {
    grant,
    use,
    useSignature: await signFreeCreditMessage(
      'use',
      use,
      (options.buyerKey ?? buyer).signer,
    ),
    sellerSignature: await signFreeCreditMessage(
      'reserve',
      use,
      (options.sellerKey ?? seller).signer,
    ),
  };
}

export async function reportBody(
  useId: string,
  inputTokens: number,
  sellerKey = seller,
  sellerAddress = seller.address,
  outputTokens = 0,
  cachedInputTokens?: number | null,
) {
  const report = {
    useId,
    seller: sellerAddress,
    inputTokens,
    outputTokens,
    ...(cachedInputTokens !== undefined && { cachedInputTokens }),
  };
  return {
    ...report,
    sellerSignature: await signFreeCreditMessage(
      'report',
      report,
      sellerKey.signer,
    ),
  };
}

export function remaining(credit: CreditsFixture): number {
  return Number(credit.dump('credit_grants')[0]?.remaining_usd_micros);
}

export async function claimedFixture(
  options: Parameters<typeof fixture>[0] = {},
) {
  const credit = fixture(options);
  const grant = await claimGrant(credit, buyer, 101);
  return { credit, grant };
}
