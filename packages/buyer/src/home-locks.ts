import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { processLockBlocked } from '@gyblos/runtime/private-file';

import { BUYER_DISCOVERY } from './constants';

export async function blockedHomeLock(
  environment: HomeEnvironment,
  uses: { discovery?: unknown; identity?: unknown },
) {
  const files = [
    ...(uses.discovery ? [BUYER_DISCOVERY.lockFile] : []),
    ...(uses.identity ? [ROLE_FILES.identityStateLock] : []),
  ];
  for (const file of files)
    if (
      await processLockBlocked(rolePathIn(environment, P2P_ROLES.BUYER, file))
    )
      return file;
  return undefined;
}
