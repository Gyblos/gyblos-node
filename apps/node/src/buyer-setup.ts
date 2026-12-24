// Prepares only the buyer's pinned public tokenizer; never starts an engine or reads role keys.
import { prepareModelTokenizer } from '@gyblos/node/artifacts';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { LegacyLayoutError } from '@gyblos/node/home';

import { CLI_FAILURE_CODES } from './cli-constants';
import { codeHint } from './cli-hints';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer setup   (takes no options)\n';

export async function main(args: readonly string[] = []) {
  if (args.length > 0) {
    process.stderr.write(USAGE);
    return EXIT.failure;
  }
  await prepareModelTokenizer();
  console.log('Pinned buyer tokenizer verified.');
  return undefined;
}

function setupFailure(error: unknown) {
  const message = 'Could not prepare the buyer tokenizer.';
  if (error instanceof LegacyLayoutError)
    return `${message.slice(0, -1)}: ${codeHint(error.code)}`;
  if ((error as NodeJS.ErrnoException).path !== undefined)
    return `${message} ${CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE.remediation}`;
  const unreachable =
    error instanceof TypeError ||
    error instanceof DOMException ||
    (error instanceof NodeError &&
      error.code === NODE_ERROR_CODES.TOKENIZER_DOWNLOAD_FAILED);
  return unreachable
    ? `${message} ${CLI_FAILURE_CODES.REMOTE_FAILED.remediation}`
    : message;
}

export async function setupCommand(args: readonly string[]) {
  try {
    return await main(args);
  } catch (error) {
    console.error(setupFailure(error));
    return EXIT.failure;
  }
}
