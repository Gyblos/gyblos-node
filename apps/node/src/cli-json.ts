import { failureDocument, successDocument, writeResult } from './cli-result';
import type { CliFailureEntry } from './constants';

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
