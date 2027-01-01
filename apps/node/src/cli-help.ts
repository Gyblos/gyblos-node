import { jsonRequested, SEPARATOR } from './cli-json';
import { CLI_JSON_FLAG } from './constants';

export interface HelpRequest {
  readonly path: readonly string[];
  readonly json: boolean;
}

const HELP_FLAGS = new Set(['--help', '-h']);
const COMMAND_WORD = /^[a-z][a-z-]*$/;
const USAGE_PREFIX = /^Usage: /;
const CONTINUATION = '       ';

export function helpRequest(args: readonly string[]): HelpRequest | undefined {
  const end = args.indexOf(SEPARATOR);
  const scope = end === -1 ? args : args.slice(0, end);
  const flag = scope.findIndex((word) => HELP_FLAGS.has(word));
  if (flag === -1) return undefined;
  const path: string[] = [];
  for (const word of scope.slice(0, flag)) {
    if (word === CLI_JSON_FLAG) continue;
    if (word.startsWith('-')) break;
    path.push(word);
  }
  return { path, json: jsonRequested(args) };
}

function commandWords(line: string): string[] {
  const [binary, ...rest] = line.trim().replace(USAGE_PREFIX, '').split(/\s+/);
  if (binary !== 'gyblos') return [];
  const words: string[] = [];
  for (const word of rest) {
    if (!COMMAND_WORD.test(word)) break;
    words.push(word);
  }
  return words;
}

export function helpUsage(usage: string, path: readonly string[]): string {
  if (!path.length) return usage;
  const matched: string[] = [];
  let longest = 0;
  for (const line of usage.split('\n')) {
    const words = commandWords(line);
    let length = 0;
    while (length < words.length && words[length] === path[length]) length++;
    if (!length || length < longest) continue;
    if (length > longest) {
      longest = length;
      matched.length = 0;
    }
    matched.push(line);
  }
  if (!longest || (longest === 1 && matched.length > 1)) return usage;
  const body = matched.map((line, index) => {
    const start = index === 0 ? 'Usage: ' : CONTINUATION;
    return `${start}${line.trim().replace(USAGE_PREFIX, '')}`;
  });
  return `${body.join('\n')}\n`;
}
