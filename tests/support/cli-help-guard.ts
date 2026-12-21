import { appendFileSync } from 'node:fs';

const LOG = process.env.GYBLOS_HELP_GUARD_LOG;

function refuse(what: string): never {
  if (LOG) appendFileSync(LOG, `${what}\n`);
  throw new Error(`network call refused during a help test: ${what}`);
}

globalThis.fetch = async (input: unknown) => refuse(`fetch ${String(input)}`);
