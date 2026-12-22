import { setTimeout as wait } from 'node:timers/promises';

import { holdShutdown, shutdownSignal } from '@gyblos/runtime/process';

const LONG = 60_000;
const TURN = 200;
const interrupt = () => process.kill(process.pid, 'SIGINT');
const say = (text: string) => process.stdout.write(`${text}\n`);
const stop = () => shutdownSignal((notice) => say(`notice: ${notice}`));

const scenarios: Record<string, () => Promise<void>> = {
  async immediate() {
    const release = holdShutdown();
    interrupt();
    release();
    await wait(LONG);
  },
  async nested() {
    const first = holdShutdown();
    const second = holdShutdown();
    interrupt();
    await wait(TURN);
    first();
    await wait(TURN);
    say('second hold finished');
    second();
    await wait(LONG);
  },
  async idle() {
    holdShutdown()();
    await wait(TURN);
    say('released');
    interrupt();
    await wait(LONG);
  },
  async handlerBeforeSignal() {
    const release = holdShutdown();
    const { signalled } = stop();
    interrupt();
    await signalled;
    release();
    await wait(TURN);
    say('stopped once');
  },
  async handlerAfterSignal() {
    const release = holdShutdown();
    interrupt();
    await wait(TURN);
    const { signalled } = stop();
    release();
    await signalled;
    await wait(TURN);
    say('stopped once');
  },
};

const scenario = scenarios[process.argv[2] ?? ''];
if (!scenario) throw new Error('unknown scenario');
setInterval(() => undefined, LONG);
await scenario();
process.exit(0);
