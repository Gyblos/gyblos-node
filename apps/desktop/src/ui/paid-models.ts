import {
  atomicToUsdc,
  pricePerMtokToAtomicPerMtok,
  usdcToAtomic,
} from '@gyblos/node/node-config-price';
import type { BuyerApiPolicy } from '@gyblos/protocol/buyer-api';

import { X402_ACTION } from '../x402/constants';
import { PAID_MODELS_DEFAULT, PAID_MODELS_STATUS } from './constants';

export type PaidPolicy = Pick<
  BuyerApiPolicy,
  'policyId' | 'maxAtomic' | 'paidAuto' | 'autoPrices' | 'autoRoutes'
>;
export interface PaidDraft {
  enabled: boolean;
  perAnswer: string;
  input: string;
  output: string;
}
export interface PaidSaveInput {
  action: typeof X402_ACTION.CONFIGURE_PAID;
  policyId: string;
  maxAtomic: string;
  autoPrices: {
    inputAtomicPerMtok: string;
    outputAtomicPerMtok: string;
  } | null;
}
export type PaidModelsStatus =
  (typeof PAID_MODELS_STATUS)[keyof typeof PAID_MODELS_STATUS];

export function paidDraftFromPolicy(policy: PaidPolicy | null): PaidDraft {
  const saved = (atomic: string | undefined, fallback: string) =>
    atomic !== undefined && BigInt(atomic) > 0n
      ? atomicToUsdc(BigInt(atomic))
      : fallback;
  return {
    enabled: policy?.paidAuto === true,
    perAnswer: saved(policy?.maxAtomic, PAID_MODELS_DEFAULT.PER_ANSWER),
    input: saved(
      policy?.autoPrices?.inputAtomicPerMtok,
      PAID_MODELS_DEFAULT.INPUT,
    ),
    output: saved(
      policy?.autoPrices?.outputAtomicPerMtok,
      PAID_MODELS_DEFAULT.OUTPUT,
    ),
  };
}
export function samePaidDraft(left: PaidDraft, right: PaidDraft) {
  return (
    left.enabled === right.enabled &&
    left.perAnswer === right.perAnswer &&
    left.input === right.input &&
    left.output === right.output
  );
}
export function paidSaveInput(
  policy: PaidPolicy | null,
  draft: PaidDraft,
): PaidSaveInput | null {
  if (!policy) return null;
  if (!draft.enabled)
    return {
      action: X402_ACTION.CONFIGURE_PAID,
      policyId: policy.policyId,
      maxAtomic: policy.maxAtomic,
      autoPrices: null,
    };
  try {
    const maxAtomic = usdcToAtomic(draft.perAnswer);
    const input = pricePerMtokToAtomicPerMtok(draft.input);
    const output = pricePerMtokToAtomicPerMtok(draft.output);
    if (maxAtomic === 0n || (input === 0n && output === 0n)) return null;
    return {
      action: X402_ACTION.CONFIGURE_PAID,
      policyId: policy.policyId,
      maxAtomic: String(maxAtomic),
      autoPrices: {
        inputAtomicPerMtok: String(input),
        outputAtomicPerMtok: String(output),
      },
    };
  } catch {
    return null;
  }
}
export function paidModelsStatus({
  policy,
  managed,
  sessionOpen,
}: {
  policy: PaidPolicy | null;
  managed: boolean;
  sessionOpen: boolean;
}): PaidModelsStatus {
  if (!policy) return PAID_MODELS_STATUS.UNAVAILABLE;
  if (!managed) return PAID_MODELS_STATUS.EXTERNAL;
  if (sessionOpen) return PAID_MODELS_STATUS.SESSION;
  if (!policy.autoRoutes?.length) return PAID_MODELS_STATUS.NO_DISCOVERY;
  return PAID_MODELS_STATUS.EDITABLE;
}
export function parsePaidMaximum(value: string) {
  try {
    return usdcToAtomic(value);
  } catch {
    return null;
  }
}
export function parsePaidPrice(value: string) {
  try {
    return pricePerMtokToAtomicPerMtok(value);
  } catch {
    return null;
  }
}
