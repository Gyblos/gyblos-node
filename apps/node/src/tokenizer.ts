// Prepares the pinned public recount tokenizer for either role; never starts an engine or reads role keys.
import { prepareModelTokenizer } from '@gyblos/node/artifacts';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';

import { CLI_FAILURE_CODES } from './cli-constants';
import { jsonFailure, jsonSuccess } from './cli-json';
import { CLI_JSON_FLAG, EXIT } from './constants';

const DOWNLOAD_FAILED =
  'the pinned tokenizer could not be downloaded; check the connection and run it again';

const downloadFailure = (error: unknown) =>
  error instanceof NodeError &&
  error.code === NODE_ERROR_CODES.TOKENIZER_DOWNLOAD_FAILED
    ? error.code
    : undefined;

export async function main(
  args: readonly string[] = [],
  prepare: () => Promise<unknown> = prepareModelTokenizer,
  stdout: (text: string) => void = (text) => process.stdout.write(text),
  stderr: (text: string) => void = (text) => process.stderr.write(text),
) {
  const json = args.includes(CLI_JSON_FLAG);
  try {
    await prepare();
  } catch (error) {
    const code = downloadFailure(error);
    if (json)
      return code
        ? jsonFailure(
            { stdout },
            CLI_FAILURE_CODES.REMOTE_FAILED,
            DOWNLOAD_FAILED,
            EXIT.failure,
            { code },
          )
        : jsonFailure(
            { stdout },
            CLI_FAILURE_CODES.UNEXPECTED,
            'the pinned tokenizer could not be verified',
            EXIT.failure,
          );
    if (!code) throw error;
    stderr(`gyblos tokenizer: ${code}: ${DOWNLOAD_FAILED}\n`);
    return EXIT.failure;
  }
  if (json) return jsonSuccess({ stdout }, { tokenizer: 'verified' });
  stdout('Pinned tokenizer verified.\n');
  return undefined;
}
