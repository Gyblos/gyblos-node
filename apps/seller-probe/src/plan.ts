import {
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import type {
  ModelSelection,
  PublicModelV2,
  TokenPricesV2,
} from '@gyblos/protocol/control-types';
import { supportsBaseProfile } from '@gyblos/protocol/public-v2';

import { FREE_ATOMIC, SELLER_PROBE } from './constants';

export interface ProbeTarget {
  nodeId: string;
  selection: ModelSelection;
}

export interface ProbeListing {
  catalog: {
    nodeId: string;
    models: readonly (ModelSelection &
      Pick<PublicModelV2, 'profiles'> & {
        pricing: TokenPricesV2;
        reasoning: readonly ReasoningLevel[];
      })[];
  };
}

export function probeTargets(
  listed: readonly ProbeListing[],
  cap: number,
  draw: () => number = () => 0,
): ProbeTarget[] {
  const targets = new Map<string, ProbeTarget>();
  for (const { catalog } of listed)
    for (const item of catalog.models) {
      if (
        !supportsBaseProfile(item) ||
        item.pricing.inputAtomicPerMtok !== FREE_ATOMIC ||
        item.pricing.outputAtomicPerMtok !== FREE_ATOMIC ||
        !item.reasoning.includes(REASONING_LEVELS.OFF)
      )
        continue;
      const selection = {
        modelId: item.modelId,
        variant: item.variant,
        quantization: item.quantization,
      };
      const key = JSON.stringify([catalog.nodeId, selection]);
      if (!targets.has(key))
        targets.set(key, { nodeId: catalog.nodeId, selection });
    }
  const ordered = [...targets.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([, target]) => target);
  const offset = Math.floor(draw() * ordered.length);
  return [...ordered.slice(offset), ...ordered.slice(0, offset)].slice(
    0,
    Math.min(cap, SELLER_PROBE.maxProbesPerRun),
  );
}

export function probeRoute(target: ProbeTarget) {
  return {
    pinnedNodeId: target.nodeId,
    previousSeller: target.nodeId,
    open: true,
  } as const;
}
