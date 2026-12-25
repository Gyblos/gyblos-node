import { spawn } from 'node:child_process';

import { agentMissing, CODING_AGENTS } from '../tools';
import { REAL_KEY_FILE, REAL_RESULTS } from './constants';
import { RealRunRefusal } from './key';
import { REAL_MODES, realSession, type RealMode } from './session';

const USAGE = `pnpm lab:real-agents check   one run, about 0.02 USD
pnpm lab:real-agents full    24 runs, about 0.41 USD; run it again to go on after a stop`;

async function main(): Promise<number> {
  const mode = Object.values(REAL_MODES).find(
    (known: RealMode) => known === process.argv[2],
  );
  if (!mode || process.argv.length !== 3) {
    console.error(USAGE);
    return 2;
  }
  if (process.platform !== 'darwin')
    throw new RealRunRefusal('This test needs macOS, for its sandbox.');
  for (const agent of Object.values(CODING_AGENTS)) {
    const missing = agentMissing(agent);
    if (missing) throw new RealRunRefusal(missing);
  }
  spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], {
    stdio: 'ignore',
  }).unref();
  console.log(
    'The agents run commands on this Mac in a sandbox. They could still read the environment of your other open programs, so close programs that hold secrets there.',
  );
  const interrupted = new AbortController();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.once(signal, () => {
      console.error('Stopping. This takes a few seconds.');
      interrupted.abort();
    });
  const passed = await realSession({
    mode,
    keyFile: REAL_KEY_FILE,
    results: REAL_RESULTS,
    request: fetch,
    signal: interrupted.signal,
    say: (line) => console.log(line),
  });
  return passed ? 0 : 1;
}

process.exitCode = await main().catch((error: unknown) => {
  console.error(
    error instanceof RealRunRefusal
      ? error.message
      : `The test stopped by an error of its own: ${error instanceof Error ? error.name : 'unknown'}`,
  );
  return 1;
});
