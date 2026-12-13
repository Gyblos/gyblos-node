import type { Condition } from './conditions';
import type { RunArgs } from './run';

export interface Args extends Omit<RunArgs, 'out'> {
  out: string;
  command: 'run' | 'verify' | 'tasks' | 'score' | 'judge';
  results?: string;
  model: string;
}

function usage(): never {
  throw new Error(
    [
      'Usage:',
      '  harness.ts tasks',
      '  harness.ts run --task <id> --condition A|B|C --replicate <n> --model <id> --out <dir> --agent "<command>" [--set-b <ref>] [--keep] [--force]',
      '  harness.ts verify --task <id> [--set-b <ref>]',
      '  harness.ts score --results <dir>',
      '  harness.ts judge --results <dir> --out <dir>',
    ].join('\n'),
  );
}

export function parseArgs(argv: readonly string[]): Args {
  const command = argv[0];
  const out: Args = {
    command: 'tasks',
    condition: 'A',
    replicate: 1,
    out: '',
    results: '',
    agent: '',
    keep: false,
    force: false,
    model: '',
    setB: '7c2e91d',
  };
  if (command === 'tasks') return out;
  if (
    command !== 'run' &&
    command !== 'verify' &&
    command !== 'score' &&
    command !== 'judge'
  )
    usage();
  out.command = command;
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
    else if (key === '--set-b') out.setB = value;
    else if (key === '--results') out.results = value;
    else if (key === '--model') out.model = value;
    else usage();
  }
  if (command === 'score' || command === 'judge') {
    if (!out.results) usage();
    if (command === 'judge' && !out.out) usage();
    return out;
  }
  if (!out.task) usage();
  if (command === 'run') {
    if (!out.out || !out.agent || !out.model) usage();
    if (!['A', 'B', 'C'].includes(out.condition)) usage();
    if (!Number.isSafeInteger(out.replicate) || out.replicate < 1) usage();
  }
  return out;
}
