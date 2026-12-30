import type { HomeEnvironment } from '@gyblos/config/home';

import {
  DOCTOR_CHECKS,
  DOCTOR_CODES,
  DOCTOR_STATUS,
  type DoctorStatus,
} from './constants';
import { createSellerEngine } from './engine-registry';
import type { SellerSettings } from './seller-settings';

interface ProbeOptions {
  environment: HomeEnvironment;
  probes?: { fetch?: typeof fetch };
}

export const engineDependencies = (options: ProbeOptions) => ({
  fetch: options.probes?.fetch ?? globalThis.fetch,
  environment: options.environment,
});

export async function engineCapacity(
  { limits, offers }: Pick<SellerSettings, 'limits' | 'offers'>,
  engines: readonly { status: DoctorStatus }[],
  options: ProbeOptions,
) {
  const checks = [];
  for (const [index, { engine, offer }] of offers.entries()) {
    const requests =
      offer.maxConcurrentRequests ?? limits.maxConcurrentRequests ?? 1;
    if (requests === 1 || engines[index]?.status !== DOCTOR_STATUS.OK) continue;
    const { parallelRequests } = createSellerEngine(
      engine,
      engineDependencies(options),
    );
    const parallel = await parallelRequests?.();
    if (parallel === undefined) continue;
    const lower = parallel < requests;
    checks.push({
      check: DOCTOR_CHECKS.CAPACITY,
      status: lower ? DOCTOR_STATUS.WARN : DOCTOR_STATUS.OK,
      code: lower ? DOCTOR_CODES.ENGINE_LIMIT_LOWER : DOCTOR_CODES.READY,
      offer: engine.index,
    });
  }
  return checks;
}
