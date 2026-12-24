import type { CliFailureEntry } from './cli-constants';
import { failureDocument, successDocument, writeResult } from './cli-result';
import { CLI_JSON_FLAG } from './constants';

export const SEPARATOR = '--';

export function jsonRequested(args: readonly string[]) {
  const separator = args.indexOf(SEPARATOR);
  return (separator === -1 ? args : args.slice(0, separator)).includes(
    CLI_JSON_FLAG,
  );
}

export function jsonArguments(args: readonly string[]) {
  const separator = args.indexOf(SEPARATOR);
  const limit = separator === -1 ? args.length : separator;
  const json = jsonRequested(args);
  return {
    json,
    args: json
      ? args.filter(
          (value, index) => !(index < limit && value === CLI_JSON_FLAG),
        )
      : [...args],
  };
}

export function jsonFailure(
  output: { stdout: (text: string) => void },
  entry: CliFailureEntry,
  message: string,
  exit: number,
  detail?: Record<string, unknown>,
): number {
  return writeResult(output, failureDocument(entry, message, detail), exit);
}

export function jsonSuccess(
  output: { stdout: (text: string) => void },
  data: unknown,
): number {
  return writeResult(output, successDocument(data));
}

export const documents = (output: {
  stdout: (text: string) => void;
  document?: (text: string) => void;
}) => ({ stdout: output.document ?? output.stdout });

export const stdoutOutput = () => ({
  stdout: (text: string) => process.stdout.write(text),
});
