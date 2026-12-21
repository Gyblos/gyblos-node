import type {
  ModelSelection,
  ReasoningLevel,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';

export interface ProbeTarget {
  nodeId: string;
  selection: ModelSelection;
}

export interface ProbeListing {
  catalog: {
    nodeId: string;
    models: readonly (ModelSelection & {
      pricing: TokenPricesV2;
      reasoning: readonly ReasoningLevel[];
    })[];
  };
}

export function probeTargets(
  listed: readonly ProbeListing[],
  cap: number,
): ProbeTarget[] {
  return [];
}
