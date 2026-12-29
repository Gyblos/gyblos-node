import { CACHE_USAGE_OPTION, CONTROL_CODES } from '@gyblos/protocol/constants';

import { controlFixture } from './control-fixture';

export const rates = {
  inputAtomicPerMtok: '100000',
  outputAtomicPerMtok: '200000',
};
export const cached = { ...rates, cachedInputAtomicPerMtok: '20000' };
export const forbidden = { code: CONTROL_CODES.POLICY };

export async function fixtureWithPrice() {
  const fixture = await controlFixture(false, rates);
  fixture.context.models = fixture.context.models.map((model) => ({
    ...model,
    cacheUsage: true,
    cachedInputAtomicPerMtok: '20000',
  }));
  fixture.request.params.options = [CACHE_USAGE_OPTION];
  return fixture;
}
