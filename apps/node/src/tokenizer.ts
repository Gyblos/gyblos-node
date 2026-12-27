// Prepares the pinned public recount tokenizer for either role; never starts an engine or reads role keys.
import { parseArgs } from 'node:util';

import { prepareModelTokenizer } from '@gyblos/node/artifacts';
import { NODE_ERROR_CODES } from '@gyblos/node/constants';
import { NodeError } from '@gyblos/node/errors';
import { usesPinnedTokenizer } from '@gyblos/protocol/models';

import { CLI_FAILURE_CODES } from './cli-constants';
import { jsonFailure, jsonSuccess } from './cli-json';
import { EXIT } from './constants';

const DOWNLOAD_FAILED =
  'the pinned tokenizer could not be downloaded; check the connection and run it again';

const downloadFailure = (error: unknown) =>
  error instanceof NodeError &&
  error.code === NODE_ERROR_CODES.TOKENIZER_DOWNLOAD_FAILED
    ? error.code
    : undefined;

function parseTokenizerArgs(args: readonly string[]) {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: {
        json: { type: 'boolean' },
        model: { type: 'string' },
      },
      allowPositionals: false,
    });
    return values.model === undefined || usesPinnedTokenizer(values.model)
      ? values
      : undefined;
  } catch {
    return undefined;
  }
}

export function validTokenizerArgs(args: readonly string[]) {
  return parseTokenizerArgs(args) !== undefined;
}

export async function main(
  args: readonly string[] = [],
  prepare: (modelId?: string) => Promise<unknown> = (modelId) =>
    prepareModelTokenizer(process.env, modelId),
  stdout: (text: string) => void = (text) => process.stdout.write(text),
  stderr: (text: string) => void = (text) => process.stderr.write(text),
) {
  const values = parseTokenizerArgs(args);
  if (!values)
    throw new Error('Usage: gyblos tokenizer [--model <id>] [--json]');
  const json = values.json === true;
  try {
    await prepare(values.model);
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
