import { randomInt } from 'node:crypto';

import { fetchModels, fetchSellers } from '@gyblos/discovery-http';

import {
  SELLER_PROBE,
  SELLER_PROBE_CODES,
  SellerProbeError,
} from './constants';
import { probeTargets, type ProbeListing } from './plan';
import { stopped } from './run';

const draw = () => randomInt(SELLER_PROBE.drawRange) / SELLER_PROBE.drawRange;

export async function discoverTargets(baseUrl: string, signal: AbortSignal) {
  const read = { baseUrl, fetch, signal, timeoutMs: SELLER_PROBE.discoveryMs };
  try {
    const listed: ProbeListing[] = [];
    for (const model of await fetchModels(read))
      listed.push(
        ...(
          await fetchSellers({
            ...read,
            model,
            now: Date.now,
            limit: SELLER_PROBE.sellersPerModel,
          })
        ).sellers,
      );
    return probeTargets(listed, SELLER_PROBE.maxProbesPerRun, draw);
  } catch {
    stopped(signal);
    throw new SellerProbeError(SELLER_PROBE_CODES.DISCOVERY);
  }
}
