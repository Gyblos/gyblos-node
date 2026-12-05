import { ROLE_FILES, rolePathIn, type HomeEnvironment } from '@gyblos/config';
import { PromoRedemptionLedger } from '@gyblos/core/promo-codes';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import {
  acquireProcessLock,
  readPrivateFile,
  writePrivateFile,
} from '@gyblos/runtime/private-file';

const MAX_REDEMPTION_BYTES = 65536;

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
      `${JSON.stringify(ledger.snapshot(), null, 2)}\n`,
      MAX_REDEMPTION_BYTES,
    );
  } finally {
    await lock.release();
  }
}

export async function loadPromoRedemptions(
  environment: HomeEnvironment,
): Promise<PromoRedemptionLedger> {
  const path = rolePathIn(
    environment,
    P2P_ROLES.SELLER,
    ROLE_FILES.sellerPromoRedemptions,
  );
  const data = await readPrivateFile(path, MAX_REDEMPTION_BYTES).catch(
    () => undefined,
  );
  let rows: unknown;
  if (data !== undefined) {
    try {
      rows = JSON.parse(data);
    } catch {
      rows = undefined;
    }
  }
  let ledger: PromoRedemptionLedger;
  ledger = PromoRedemptionLedger.restore(rows, () => {
    void persist(environment, ledger).catch(() => undefined);
  });
  return ledger;
}
