import {
  FREE_BUYER_STARTUP,
  type FreeBuyerStartupReason,
} from '@gyblos/buyer/constants';
import { BuyerSelectionError } from '@gyblos/buyer/selection-config';
import type { HomeEnvironment } from '@gyblos/config';
import { batchPoolPathsIn } from '@gyblos/config/home-payments';
import { buyerConfigPaths } from '@gyblos/node/buyer-config-file';
import { BUYER_SELECTION_FILE } from '@gyblos/node/buyer-init-constants';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { PRIVATE_FILE_CODES } from '@gyblos/runtime/constants';
import {
  PrivateFileError,
  processLockHeld,
  readPrivateFile,
} from '@gyblos/runtime/private-file';

import { startupHint } from './buyer-free-main';
import { unsafeBuyerHome, type BuyerHomeFailure } from './buyer-unsafe-home';
import { CLI_FAILURE_CODES } from './cli-constants';

const RETIRED_SETTINGS: ReadonlySet<string> = new Set([
  FREE_BUYER_STARTUP.SESSION_REQUIRED,
  FREE_BUYER_STARTUP.DEPOSIT_MINIMUM,
  FREE_BUYER_STARTUP.CHANNEL_ID_RETIRED,
  FREE_BUYER_STARTUP.TOTAL_DEPOSIT_RETIRED,
]);

const isStartupReason = (code: string): code is FreeBuyerStartupReason =>
  RETIRED_SETTINGS.has(code);

const UNREADABLE: BuyerHomeFailure = {
  cause: CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE.remediation,
  code: PRIVATE_FILE_CODES.UNAVAILABLE,
  entry: CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE,
};

export async function settingsFailure(
  error: unknown,
  environment: HomeEnvironment,
): Promise<BuyerHomeFailure | undefined> {
  if (!(error instanceof BuyerSelectionError)) return undefined;
  const unsafe = await unsafeBuyerHome(environment);
  if (unsafe) return unsafe;
  const unreadable = await readPrivateFile(
    buyerConfigPaths(environment).config,
    BUYER_SELECTION_FILE.maxBytes,
  ).then(
    () => false,
    () => true,
  );
  if (unreadable) return UNREADABLE;
  const code = isStartupReason(error.code)
    ? error.code
    : FREE_BUYER_STARTUP.SELECTION_INVALID;
  return {
    cause: startupHint(code),
    code,
    entry: CLI_FAILURE_CODES.CONFIG_INVALID,
  };
}

export async function buyerHomeFailure(
  error: unknown,
  environment: HomeEnvironment,
): Promise<BuyerHomeFailure | undefined> {
  const settings = await settingsFailure(error, environment);
  if (settings) return settings;
  const unsafe = await unsafeBuyerHome(environment);
  if (unsafe) return unsafe;
  if (error instanceof PrivateFileError) return UNREADABLE;
  if (
    !(error instanceof NodeError) ||
    error.code !== NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE
  )
    return undefined;
  const { runtimeLock } = batchPoolPathsIn(environment);
  if (!(await processLockHeld(runtimeLock).catch(() => false)))
    return UNREADABLE;
  return {
    cause: startupHint(FREE_BUYER_STARTUP.JOURNAL),
    code: FREE_BUYER_STARTUP.JOURNAL,
    entry: CLI_FAILURE_CODES.ALREADY_RUNNING,
  };
}

export const withCause = (message: string, { cause }: BuyerHomeFailure) =>
  /^[A-Z]/.test(cause)
    ? `${message} ${cause}`
    : `${message.replace(/\.$/, '')}: ${cause}`;
