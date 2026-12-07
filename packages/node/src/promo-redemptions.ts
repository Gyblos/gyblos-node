import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { PromoRedemptionLedger } from '@gyblos/core/promo-codes';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

import { NODE_ERROR_CODES } from './constants';
import { NodeError } from './errors';

const MAX_REDEMPTION_BYTES = 262144;

async function persist(
  environment: HomeEnvironment,
  ledger: PromoRedemptionLedger,
): Promise<void> {
  const path = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptions,
  );
  const lock = await acquireProcessLock(
    rolePathIn(
      environment,
      P2P_ROLES.SELLER,
      ROLE_FILES.sellerPromoRedemptionsLock,
    ),
  );
  try {
    await lock.verify();
    await writePrivateFile(
      path,
      `${JSON.stringify(ledger.snapshot())}\n`,
      MAX_REDEMPTION_BYTES,
    );
  } finally {
    await lock.release();
  }
}

async function readRedemptionRows(
  environment: HomeEnvironment,
): Promise<unknown> {
  const path = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptions,
  );
  let data: string | undefined;
  try {
    data = await readPrivateFile(path, MAX_REDEMPTION_BYTES);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new NodeError(NODE_ERROR_CODES.PROMO_REDEMPTIONS_UNAVAILABLE);
  }
  if (data === undefined) return undefined;
  let rows: unknown;
  try {
    rows = JSON.parse(data);
  } catch {
    throw new NodeError(NODE_ERROR_CODES.PROMO_REDEMPTIONS_UNAVAILABLE);
  }
  if (rows === null || typeof rows !== 'object' || Array.isArray(rows))
    throw new NodeError(NODE_ERROR_CODES.PROMO_REDEMPTIONS_UNAVAILABLE);
  return rows;
}

export async function readPromoRedemptions(
  environment: HomeEnvironment,
): Promise<Record<string, string>> {
  return PromoRedemptionLedger.restore(
    await readRedemptionRows(environment),
  ).snapshot();
}

export async function loadPromoRedemptions(
  environment: HomeEnvironment,
): Promise<PromoRedemptionLedger> {
  const rows = await readRedemptionRows(environment);
  const ledger = PromoRedemptionLedger.restore(rows);
  ledger.setOnRedeem(() => {
    void persist(environment, ledger).catch(() => ledger.poison());
  });
  if (rows !== undefined) await persist(environment, ledger);
  return ledger;
}
