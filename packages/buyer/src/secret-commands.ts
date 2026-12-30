import { posix } from 'node:path';

import type { ToolCall } from '@gyblos/protocol/tools';

import {
  SECRET_COMMAND_FIELDS,
  SECRET_COMMAND_REFUSAL,
  SECRET_LIMITS,
} from './secret-constants';
import { isJson, type Rewrite } from './secret-json';

interface CommandRewrites {
  readonly holdsKey: (text: string) => boolean;
  readonly content: Rewrite;
  readonly patch: Rewrite;
}

const PATH = `(?:[^\\s'"\`$&;|<>()*?#\\\\]+|'[^'<\\\\\\n]+'|"[^"<$\`\\\\\\n]+")`;
const HEREDOC = `<< ?(?:'\\w+'|"\\w+")`;
const FILE = `>>? ?${PATH}`;
const WRITES_FILE = new RegExp(
  `^\\s*(?:(?:cd|mkdir -p) ${PATH} && )*(?:apply_patch ${HEREDOC}|cat ${FILE} ${HEREDOC}|cat ${HEREDOC} ${FILE})$`,
  'u',
);
const PATCHES = /\bapply_patch <<[^<]+$/u;
const MARK = /<< ?["'](\w+)/u;
const PLACES = new RegExp(`(cd|mkdir -p|>>?) ?(${PATH})`, 'gu');
const DEVICES =
  /^\/(?:dev|proc)(?:\/|$)|\/dev\/(?:std\w+|fd|tty|tcp|udp)(?:\/|$)|\/proc\/(?:self|\d+)\//iu;
const SHELL = /(?:^|[\\/])(?:ba|z)?sh(?:\.exe)?$/iu;
const RUNS_SCRIPT = /^-l?c$/u;
const REFUSED = ['sh', '-c', SECRET_COMMAND_REFUSAL] as const;

function reachesDevice(head: string): boolean {
  let folder = '/folder';
  return [...head.matchAll(PLACES)].some(([, verb, place = '']) => {
    const path = place.replaceAll(/["']/gu, '');
    const full = posix.resolve(folder, path);
    if (verb === 'cd') folder = full;
    return path.startsWith('//') || DEVICES.test(full);
  });
}

function shownScript(
  script: string,
  { holdsKey, content, patch }: CommandRewrites,
): string {
  if (!holdsKey(script)) return script;
  const [head = '', ...lines] = script.split('\n');
  const mark = MARK.exec(head)?.[1];
  while (lines.at(-1) === '') lines.pop();
  if (
    head.length > SECRET_LIMITS.commandCharacters ||
    !WRITES_FILE.test(head) ||
    reachesDevice(head) ||
    holdsKey(head) ||
    lines.pop() !== mark
  )
    return SECRET_COMMAND_REFUSAL;
  const body = lines.join('\n');
  const written = (PATCHES.test(head) ? patch : content)(body);
  return written === body || written.split('\n').some((line) => line === mark)
    ? SECRET_COMMAND_REFUSAL
    : [head, written, mark].join('\n') + script.slice(script.trimEnd().length);
}

function shownWords(
  words: readonly unknown[],
  rewrites: CommandRewrites,
): readonly unknown[] {
  if (!rewrites.holdsKey(JSON.stringify(words))) return words;
  const [program, option, script, ...rest] = words;
  if (typeof program !== 'string' || typeof option !== 'string' || rest.length)
    return REFUSED;
  if (program === 'apply_patch' && script === undefined)
    return [program, rewrites.patch(option)];
  return SHELL.test(program) &&
    RUNS_SCRIPT.test(option) &&
    typeof script === 'string'
    ? [program, option, shownScript(script, rewrites)]
    : REFUSED;
}

export function shownCommand(
  call: ToolCall,
  rewrites: CommandRewrites,
): ToolCall {
  if (!isJson(call.arguments)) return call;
  const input: unknown = JSON.parse(call.arguments);
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return call;
  const shown = Object.entries(input).map(
    ([name, value]: [string, unknown]): [string, unknown] => {
      if (!SECRET_COMMAND_FIELDS.has(name)) return [name, value];
      if (typeof value === 'string')
        return [name, shownScript(value, rewrites)];
      return [name, Array.isArray(value) ? shownWords(value, rewrites) : value];
    },
  );
  return shown.every(([name, value]) => value === Reflect.get(input, name))
    ? call
    : { ...call, arguments: JSON.stringify(Object.fromEntries(shown)) };
}
