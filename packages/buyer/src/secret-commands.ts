import type { ToolCall } from '@gyblos/protocol/tools';

import {
  SECRET_COMMAND_FIELDS,
  SECRET_COMMAND_REFUSAL,
  SECRET_LIMITS,
} from './secret-constants';
import { isNetworkPath, leavesMachine } from './secret-files';
import { isJson, type Rewrite } from './secret-json';

interface CommandRewrites {
  readonly holdsKey: (text: string) => boolean;
  readonly patch: Rewrite;
}

const FOLDER = `(?!["']?//)(?:~/)?(?:[\\p{L}\\p{N}_./@][\\p{L}\\p{N}_./@-]*|'[\\p{L}\\p{N}_./@][\\p{L}\\p{N}_ ./@-]*'|"[\\p{L}\\p{N}_./@][\\p{L}\\p{N}_ ./@-]*")`;
const PATCHES = new RegExp(
  `^\\s*(?:cd ${FOLDER} && )*apply_patch << ?(["'])(\\w+)\\1$`,
  'u',
);
const CONTROL = /[^\P{Cc}\n\t]/u;
const SHELL = /(?:^|[\\/])(?:ba|z)?sh(?:\.exe)?$/iu;
const RUNS_SCRIPT = /^-l?c$/u;
const ENVIRONMENT_FIELDS = ['env', 'environment'] as const;
const REFUSED = ['sh', '-c', SECRET_COMMAND_REFUSAL] as const;

const isShell = (program: unknown) =>
  typeof program === 'string' && SHELL.test(program) && !isNetworkPath(program);

function runsElsewhere(json: string, input: object): boolean {
  const { shell }: { shell?: unknown } = input;
  return (
    leavesMachine(json) ||
    (shell !== undefined && shell !== null && !isShell(shell)) ||
    ENVIRONMENT_FIELDS.some(
      (name) => Object.keys(Reflect.get(input, name) ?? {}).length > 0,
    )
  );
}

function shownScript(
  script: string,
  { holdsKey, patch }: CommandRewrites,
): string {
  if (!holdsKey(script)) return script;
  const [head = '', ...lines] = script.split('\n');
  while (lines.at(-1) === '') lines.pop();
  if (head.length > SECRET_LIMITS.commandCharacters)
    return SECRET_COMMAND_REFUSAL;
  const mark = PATCHES.exec(head)?.[2];
  if (!mark || holdsKey(head) || lines.pop() !== mark)
    return SECRET_COMMAND_REFUSAL;
  const body = lines.join('\n');
  const written = patch(body);
  return written === body ||
    CONTROL.test(written) ||
    written.split('\n').some((line) => line === mark)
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
  if (program === 'apply_patch' && script === undefined) {
    const written = rewrites.patch(option);
    return written === option ? REFUSED : [program, written];
  }
  return isShell(program) &&
    RUNS_SCRIPT.test(option) &&
    typeof script === 'string'
    ? [program, option, shownScript(script, rewrites)]
    : REFUSED;
}

export function shownCommand(
  call: ToolCall,
  allowed: CommandRewrites,
): ToolCall {
  if (!isJson(call.arguments)) return call;
  const input: unknown = JSON.parse(call.arguments);
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return call;
  const rewrites = runsElsewhere(call.arguments, input)
    ? { ...allowed, patch: (text: string) => text }
    : allowed;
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
