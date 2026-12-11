// Owns process lifetime for the native seller daemon.
// Seller composition belongs to the node library.
import { createNode } from '@gyblos/node';
import { NodeError } from '@gyblos/node/errors';
import { shutdownSignal } from '@gyblos/runtime';

import { codeHint } from './cli-hints';
import { UPDATE } from './cli-update';
import { remindUpdate } from './cli-update-reminder';

export function logUpdates(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  write: (text: string) => void = (text) => process.stderr.write(text),
) {
  const check = () =>
    remindUpdate('seller', environment, process.cwd(), {
      fetch: (input, init) => fetch(input, init),
      now: () => Date.now(),
      platform: process.platform,
      write,
    });
  const checked = check();
  const timer = setInterval(() => void check(), UPDATE.checkIntervalMs);
  timer.unref();
  return { checked, stop: () => clearInterval(timer) };
}

export function supervisorDisconnected() {
  return new Promise<void>((done) => {
    if (typeof process.send !== 'function') return;
    if (!process.connected) {
      done();
      return;
    }
    process.once('disconnect', done);
  });
}

// Ctrl-C during startup still exits at once; after startup, the first signal stops the node and later
// ones are absorbed until withdrawal and the public-sequence write finish.
export async function main() {
  const disconnected = supervisorDisconnected();
  const node = createNode();
  let shutdown: ReturnType<typeof shutdownSignal> | undefined;
  let updates: ReturnType<typeof logUpdates> | undefined;
  try {
    await node.start();
    shutdown = shutdownSignal();
    updates = logUpdates();
    await Promise.race([shutdown.signalled, disconnected]);
  } finally {
    updates?.stop();
    try {
      await node.stop();
    } finally {
      shutdown?.dispose();
    }
  }
}

// A startup refusal with a static code prints one line with its hint instead of a stack trace.
export function startupFailure(error: unknown) {
  if (!(error instanceof NodeError)) return undefined;
  const offer =
    error.offer === undefined ? '' : ` in [[offers]] entry ${error.offer + 1}`;
  const help = codeHint(error.code);
  return `gyblos seller: startup failed${offer}: ${error.code}${help ? ` (${help})` : ''}\n`;
}

export async function start() {
  try {
    await main();
  } catch (error) {
    const line = startupFailure(error);
    if (!line) throw error;
    process.stderr.write(line, () => process.exit(1));
  }
}
