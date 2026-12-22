import { FREE_BUYER_STARTUP } from '@gyblos/buyer/constants';
import { BuyerSelectionError } from '@gyblos/buyer/selection-config';
import type { HomeEnvironment } from '@gyblos/config';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { PrivateFileError } from '@gyblos/runtime/private-file';

import { startupHint } from './buyer-free-main';
import { unsafeBuyerHome, type BuyerHomeFailure } from './buyer-unsafe-home';
import { CLI_FAILURE_CODES } from './cli-constants';

export function invalidBuyerConfig(
  error: unknown,
): BuyerHomeFailure | undefined {
  if (!(error instanceof BuyerSelectionError)) return undefined;
  return {
    cause: startupHint(FREE_BUYER_STARTUP.SELECTION_INVALID),
    code: FREE_BUYER_STARTUP.SELECTION_INVALID,
    entry: CLI_FAILURE_CODES.CONFIG_INVALID,
  };
}

const lockRefused = (error: unknown) =>
  error instanceof PrivateFileError ||
  (error instanceof NodeError &&
    error.code === NODE_ERROR_CODES.BUYER_RUNTIME_UNAVAILABLE);

export async function buyerHomeFailure(
  error: unknown,
  environment: HomeEnvironment,
): Promise<BuyerHomeFailure | undefined> {
  const invalid = invalidBuyerConfig(error);
  if (invalid) return invalid;
  const unsafe = await unsafeBuyerHome(environment);
  if (unsafe) return unsafe;
  if (!lockRefused(error)) return undefined;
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
