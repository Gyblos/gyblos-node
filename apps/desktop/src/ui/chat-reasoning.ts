// Preview-only reasoning selection from the shared catalog; never enables live engine options.
import {
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import { MODEL_CATALOG, type ReasoningSupport } from '@gyblos/protocol/models';

import type { ChatModel } from './model-types';

export type ReasoningSelection = { modelId: string; level: ReasoningLevel };
export function chatReasoningChoice(
  model: ChatModel,
  selection: ReasoningSelection | null,
) {
  if (!model.catalogId) return null;
  const support = MODEL_CATALOG.find(
    (item) => item.id === model.catalogId,
  )?.reasoning;
  if (!support || support.levels.length < 2) return null;
  const selected =
    selection?.modelId === model.id ? selection.level : undefined;
  return {
    support,
    value:
      selected && support.levels.includes(selected)
        ? selected
        : support.defaultReasoning,
  };
}
const LABELS: Record<ReasoningLevel, string> = {
  [REASONING_LEVELS.OFF]: 'Off',
  [REASONING_LEVELS.LOW]: 'Low',
  [REASONING_LEVELS.MEDIUM]: 'Medium',
  [REASONING_LEVELS.HIGH]: 'High',
};
export const reasoningLabel = (level: ReasoningLevel) => LABELS[level];
