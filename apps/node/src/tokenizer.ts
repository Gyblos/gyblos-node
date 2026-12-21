// Prepares the pinned public recount tokenizer for either role; never starts an engine or reads role keys.
import { parseArgs } from 'node:util';

import { prepareModelTokenizer } from '@gyblos/node/artifacts';

import { CLI_FAILURE_CODES } from './cli-constants';
import { failureDocument, successDocument, writeResult } from './cli-result';

function parseTokenizerArgs(args: readonly string[]) {
  try {
    return parseArgs({
      args: [...args],
      options: {
        json: { type: 'boolean' },
        model: { type: 'string' },
      },
      allowPositionals: false,
    }).values;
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
) {
  const values = parseTokenizerArgs(args);
  if (!values)
    throw new Error('Usage: gyblos tokenizer [--model <id>] [--json]');
  if (!values.json) {
    await prepare(values.model);
    stdout('Pinned tokenizer verified.\n');
    return undefined;
  }
  try {
    await prepare(values.model);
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
