// Prepares only the buyer's pinned public tokenizer; never starts an engine or reads role keys.
import { prepareModelTokenizer } from '@gyblos/node/artifacts';

import { CLI_FAILURE_CODES } from './cli-constants';
import { EXIT } from './constants';

const USAGE = 'Usage: gyblos buyer setup   (takes no options)\n';

export async function main(args: readonly string[] = []) {
  if (args.length > 0) {
    process.stderr.write(USAGE);
    return EXIT.failure;
  }
  try {
    await prepareModelTokenizer();
  } catch (error) {
    const { path } = error as NodeJS.ErrnoException;
    const { remediation } =
      path === undefined
        ? CLI_FAILURE_CODES.REMOTE_FAILED
        : CLI_FAILURE_CODES.PRIVATE_FILE_UNREADABLE;
    console.error(`Could not prepare the buyer tokenizer. ${remediation}`);
    return EXIT.failure;
  }
  console.log('Pinned buyer tokenizer verified.');
  return undefined;
}
