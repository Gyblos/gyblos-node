import {
  batchPoolPathsIn,
  batchSessionPathsIn,
} from '@gyblos/config/home-payments';
import {
  inspectBatchPool,
  inspectBatchSession,
} from '@gyblos/payments-upto/batch-session';
import { P2P_ROLES } from '@gyblos/protocol/constants';

export async function journalDispatched(
  pool: boolean,
  requestId: string,
): Promise<boolean> {
  try {
    if (pool)
      return (
        await inspectBatchPool(batchPoolPathsIn(process.env), {
          includeLegacy: false,
        })
      ).some(
        (row) =>
          row.requestId === requestId ||
          row.stored?.recordedRequests?.includes(requestId) === true,
      );
    const stored = await inspectBatchSession(
      batchSessionPathsIn(process.env, P2P_ROLES.BUYER),
    );
    return stored?.recordedRequests?.includes(requestId) === true;
  } catch {
    return false;
  }
}
