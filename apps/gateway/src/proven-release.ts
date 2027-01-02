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
  const known = new Map<string, string | symbol>();
  return {
    has: (id: string, terms = '') => known.get(id) === terms,
    async watch(id: string, run: () => Promise<Response>, terms = '') {
      const running = Symbol(id);
      const repeated = known.has(id);
      known.delete(id);
      known.set(id, running);
      const oldest = known.keys().next().value;
      if (known.size > RECEIPT_RECOVERY.releases && oldest !== undefined)
        known.delete(oldest);
      const response = await run();
      if (!repeated && (await free(response)) && known.get(id) === running)
        known.set(id, terms);
      return response;
    },
  };
}
