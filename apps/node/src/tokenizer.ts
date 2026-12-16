// Prepares the pinned public recount tokenizer for either role; never starts an engine or reads role keys.
import { prepareModelTokenizer } from '@gyblos/node/artifacts';

import { CLI_FAILURE_CODES } from './cli-constants';
import { failureDocument, successDocument, writeResult } from './cli-result';
import { CLI_JSON_FLAG } from './constants';

export async function main(
  args: readonly string[] = [],
  prepare: () => Promise<unknown> = prepareModelTokenizer,
  stdout: (text: string) => void = (text) => process.stdout.write(text),
) {
  const json = args.includes(CLI_JSON_FLAG);
  if (!json) {
    await prepare();
    stdout('Pinned tokenizer verified.\n');
    return undefined;
  }
  try {
    await prepare();
  } catch {
    return writeResult(
      { stdout },
      failureDocument(
        CLI_FAILURE_CODES.UNEXPECTED,
        'the pinned tokenizer could not be verified',
      ),
    );
  }
  return writeResult({ stdout }, successDocument({ tokenizer: 'verified' }));
}
