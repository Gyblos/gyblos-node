// Prepares only the buyer's pinned public tokenizer; never starts an engine or reads role keys.
import { prepareModelTokenizer } from '@gyblos/node/artifacts';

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
