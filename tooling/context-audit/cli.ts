import type { Condition } from './conditions';
import type { GradeArgs, RunArgs, SetupArgs } from './run';

export type Command =
  | 'run'
  | 'verify'
  | 'tasks'
  | 'score'
  | 'judge'
  | 'setup'
  | 'grade'
  | 'verdicts';

export interface Args extends Omit<RunArgs, 'out' | 'model'> {
  command: Command;
  out: string;
  model: string;
  results: string;
  worktree: string;
  verdicts: string;
}

function usage(): never {
  throw new Error(
    [
      'Usage:',
      '  harness.ts tasks',
      '  harness.ts setup --task <id> --condition A|B|C --replicate <n> --out <dir> [--set-b <ref>]',
      '  harness.ts grade --worktree <path> --task <id> --condition A|B|C --replicate <n> --model <id> --out <dir> [--force]',
      '  harness.ts run --task <id> --condition A|B|C --replicate <n> --model <id> --out <dir> --agent "<command>" [--set-b <ref>] [--keep] [--force]',
      '  harness.ts verify --task <id> [--set-b <ref>]',
      '  harness.ts score --results <dir>',
      '  harness.ts judge --results <dir> --out <dir>',
      '  harness.ts verdicts --results <dir> --verdicts <file> --out <file>',
    ].join('\n'),
  );
}

const COMMANDS: readonly string[] = [
  'run',
  'verify',
  'tasks',
  'score',
  'judge',
  'setup',
  'grade',
  'verdicts',
];

export function parseArgs(argv: readonly string[]): Args {
  const command = argv[0] ?? 'tasks';
  const out: Args = {
    command: 'tasks',
    condition: 'A',
    replicate: 1,
    out: '',
    model: '',
    agent: '',
    keep: false,
    force: false,
    setB: '7c2e91d',
    results: '',
    worktree: '',
    verdicts: '',
  };
  if (command === 'tasks') return out;
  if (!COMMANDS.includes(command)) usage();
  out.command = command as Command;
  for (let at = 1; at < argv.length; at += 1) {
    const key = argv[at];
    const value = argv[at + 1];
    if (key === '--keep' || key === '--force') {
      if (key === '--keep') out.keep = true;
      else out.force = true;
      continue;
    }
    if (value === undefined) usage();
    at += 1;
    if (key === '--task') out.task = value;
    else if (key === '--condition') out.condition = value as Condition;
    else if (key === '--replicate') out.replicate = Number(value);
    else if (key === '--out') out.out = value;
    else if (key === '--agent') out.agent = value;
    else if (key === '--model') out.model = value;
    else if (key === '--set-b') out.setB = value;
    else if (key === '--results') out.results = value;
    else if (key === '--worktree') out.worktree = value;
    else if (key === '--verdicts') out.verdicts = value;
    else usage();
  }
  if (command === 'score' || command === 'judge') {
    if (!out.results) usage();
    if (command === 'judge' && !out.out) usage();
    return out;
  }
  if (command === 'verdicts') {
    if (!out.results || !out.verdicts || !out.out) usage();
    return out;
  }
  if (command === 'setup') {
    if (!out.task || !out.out) usage();
    checkCondition(out);
    return out;
  }
  if (command === 'grade') {
    if (!out.worktree || !out.task || !out.out || !out.model) usage();
    checkCondition(out);
    checkReplicate(out);
    return out;
  }
  if (!out.task) usage();
  if (command === 'run') {
    if (!out.out || !out.agent || !out.model) usage();
    checkCondition(out);
    checkReplicate(out);
  }
  return out;
}

function checkCondition(out: Args): void {
  if (!['A', 'B', 'C'].includes(out.condition)) usage();
}

function checkReplicate(out: Args): void {
  if (!Number.isSafeInteger(out.replicate) || out.replicate < 1) usage();
}

export type { GradeArgs, RunArgs, SetupArgs };
