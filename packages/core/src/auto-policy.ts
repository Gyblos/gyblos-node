import { MODEL_IDS } from '@gyblos/protocol/constants';

export function hasVerifiableTokenCounts(modelId: string): boolean {
  return modelId === MODEL_IDS.QWEN3_0_6B;
}

export function autoMayPayFor(modelId: string, paidAuto: boolean): boolean {
  return paidAuto && hasVerifiableTokenCounts(modelId);
}
