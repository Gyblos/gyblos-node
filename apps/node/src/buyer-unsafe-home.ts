import {
  BUYER_SETTINGS_MESSAGES,
  FREE_BUYER_STARTUP,
} from '@gyblos/buyer/constants';
import type { HomeEnvironment } from '@gyblos/config';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { assertRoleHome, LegacyLayoutError } from '@gyblos/node/home';
import { P2P_ROLES } from '@gyblos/protocol/constants';

import { CLI_FAILURE_CODES, type CliFailureEntry } from './cli-constants';

export interface BuyerHomeFailure {
  cause: string;
  code: string;
  entry: CliFailureEntry;
}

export async function unsafeBuyerHome(
  environment: HomeEnvironment,
): Promise<BuyerHomeFailure | undefined> {
  const legacy = await assertRoleHome(P2P_ROLES.BUYER, environment).then(
    () => false,
    (error: unknown) => error instanceof LegacyLayoutError,
  );
  if (legacy) return undefined;
  const checked = await checkBuyerInit(environment).catch(() => undefined);
  if (checked) return undefined;
  return {
    cause: BUYER_SETTINGS_MESSAGES.UNSAFE_HOME,
    code: FREE_BUYER_STARTUP.ROLE_INVALID,
    entry: CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE,
  };
}
