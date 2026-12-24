import { lstat } from 'node:fs/promises';

import {
  BUYER_SETTINGS_MESSAGES,
  FREE_BUYER_STARTUP,
} from '@gyblos/buyer/constants';
import { blockedHomeLock } from '@gyblos/buyer/home-locks';
import {
  ROLE_FILES,
  rolePathIn,
  type HomeEnvironment,
} from '@gyblos/config/home';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { listBuyerChannels } from '@gyblos/node/buyer-channels';
import { checkBuyerInit } from '@gyblos/node/buyer-init';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { P2P_ROLES } from '@gyblos/protocol/constants';
import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';
import {
  checkPrivatePaymentPaths,
  processLockBlocked,
  processLockHeld,
} from '@gyblos/runtime/private-file';

import type { BuyerHomeFailure } from './buyer-unsafe-home';
import { CLI_FAILURE_CODES } from './cli-constants';

export const UNREADABLE_RECORDS =
  'Your payment records (the `payments` folder in the buyer home) could not be read. Do not delete them: they track the money in your open channels. Stop every buyer, make sure the folder and its files belong to you and only you can open them (`chmod 700` for folders, `chmod 600` for files), then try again. If the records are damaged, `gyblos buyer withdraw` can still ask for your deposits back; it shows when to run it again. If none of this helps, ask in the Gyblos Telegram group (t.me/gyblos) before changing anything.';
const ANOTHER_BUYER =
  'Another Gyblos buyer is running with this home. Stop it first: press Ctrl+C where `gyblos buyer start`, `free` or `chat` is running, or quit the desktop app. Then run this command again.';
const locked = (file: string) =>
  `The lock file ${file} of the buyer home could not be taken. Another buyer may be using this home, perhaps on another computer, or an earlier one ended without cleaning up. Stop every buyer that uses this home and run this command again. If it still fails, ask in the Gyblos Telegram group (t.me/gyblos) before deleting anything.`;

const NO_BUYER: BuyerHomeFailure = {
  cause: BUYER_SETTINGS_MESSAGES.INIT_REQUIRED,
  code: FREE_BUYER_STARTUP.ROLE_MISSING,
  entry: CLI_FAILURE_CODES.CONFIG_MISSING,
};

export async function roleSaved(environment: HomeEnvironment) {
  const path = rolePathIn(environment, P2P_ROLES.BUYER, ROLE_FILES.roleConfig);
  return lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
  );
}

export async function missingBuyer(
  environment: HomeEnvironment,
): Promise<BuyerHomeFailure | undefined> {
  const saved = await checkBuyerInit(environment).then(
    (home) => home.exists,
    () => true,
  );
  if (saved || (await roleSaved(environment))) return undefined;
  const channels = await listBuyerChannels(environment, Date.now()).catch(
    () => undefined,
  );
  return channels?.length === 0 ? NO_BUYER : undefined;
}

export async function busyBuyer(
  error: unknown,
  environment: HomeEnvironment,
): Promise<BuyerHomeFailure | undefined> {
  if (
    !(error instanceof NodeError) ||
    error.code !== NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE
  )
    return undefined;
  const { directory, runtimeLock } = batchPoolPathsIn(environment);
  const running = await processLockHeld(runtimeLock).catch(() => false);
  const readable =
    running ||
    (await checkPrivatePaymentPaths({ directory, lock: runtimeLock }).then(
      () => true,
      () => false,
    ));
  const file = await blockedHomeLock(environment, {
    discovery: true,
    identity: true,
  });
  const lock =
    (await processLockBlocked(runtimeLock)) || !file
      ? '`buyer-runtime.lock` in the `payments` folder'
      : `\`${file}\``;
  return readable
    ? {
        cause: running ? ANOTHER_BUYER : locked(lock),
        code: FREE_BUYER_STARTUP.JOURNAL,
        entry: CLI_FAILURE_CODES.ALREADY_RUNNING,
      }
    : {
        cause: UNREADABLE_RECORDS,
        code: PRIVATE_FILE_CODES.UNAVAILABLE,
        entry: CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE,
      };
}
