import { BUYER_API } from '@gyblos/protocol/buyer-api';

import { LIMITS } from './constants';
import { limitedText, parseJson, record } from './contract';
import { RECEIPT_RECOVERY } from './managed-constants';

async function free(response: Response) {
  if (response.ok) return false;
  const value = parseJson(await limitedText(response.clone(), LIMITS.console));
  return (
    record(value) &&
    record(value.error) &&
    (value.error[BUYER_API.NEVER_SENT_FIELD] === true ||
      value.error[BUYER_API.UNCHARGED_FIELD] === true)
  );
}

export function provenReleases() {
  const known = new Map<string, string>();
  return {
    has: (id: string, terms = '') => known.get(id) === terms,
    async watch(id: string, run: () => Promise<Response>, terms = '') {
      known.delete(id);
      const response = await run();
      if (await free(response)) {
        known.set(id, terms);
        const oldest = known.keys().next().value;
        if (known.size > RECEIPT_RECOVERY.releases && oldest !== undefined)
          known.delete(oldest);
      }
      return response;
    },
  };
}
