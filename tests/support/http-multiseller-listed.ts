import { SELLER_DISCOVERY } from '@gyblos/config';
import { MODEL_IDS } from '@gyblos/protocol/constants';

import { acceptanceWait } from './acceptance-wait';
import type { httpMultisellerHost } from './http-multiseller-host';

type Host = Awaited<ReturnType<typeof httpMultisellerHost>>;

export function httpMultiListedAgain(
  host: Host,
  list: Host['index']['storage']['list'],
  nodeId: string,
) {
  const listed = async () => {
    const rows = await list({
      model: MODEL_IDS.QWEN3_0_6B,
      now: Date.now(),
      limit: host.sellers.length,
      after: null,
    });
    return rows.some((row) => row.nodeId === nodeId);
  };
  return acceptanceWait(listed, host.signal, 2 * SELLER_DISCOVERY.tickMs);
}
