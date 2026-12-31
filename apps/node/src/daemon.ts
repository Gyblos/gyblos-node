// Owns process lifetime for the native seller daemon.
// Seller composition belongs to the node library.
import {
  BUYER_AUTH_KEYS,
  SELLER_REQUIRES_BUYER_AUTH,
} from '@gyblos/config/buyer-auth';
import type { HomeEnvironment } from '@gyblos/config/home';
import { createNode } from '@gyblos/node';
import {
  NodeError,
  startupErrorCode,
  type StartupErrorCode,
} from '@gyblos/node/errors';
import { shutdownSignal } from '@gyblos/runtime';

import { codeHint } from './cli-hints';
import { UPDATE } from './cli-update';
import { remindUpdate } from './cli-update-reminder';
import { homeFolderFailure } from './home-folder-failure';

export function logUpdates(
  environment: HomeEnvironment = process.env,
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

export const engineWaitingLine = (code: StartupErrorCode | undefined) => {
  const help = code ? codeHint(code) : '';
  return `gyblos seller: waiting for the engine: ${code ?? 'no static code'}${help ? ` (${help})` : ''}\n`;
};

function logEngineWaiting() {
  let last: string | undefined;
  return (code: StartupErrorCode | undefined) => {
    const line = engineWaitingLine(code);
    if (line !== last) process.stderr.write(line);
    last = line;
  };
}

// Ctrl-C during startup still exits at once; after startup, the first signal stops the node and later
// ones are absorbed until withdrawal and the public-sequence write finish.
export async function main() {
  const node = createNode({
    buyerAuthKeys: SELLER_REQUIRES_BUYER_AUTH ? BUYER_AUTH_KEYS : undefined,
    engineWaiting: logEngineWaiting(),
  });
  let shutdown: ReturnType<typeof shutdownSignal> | undefined;
  let updates: ReturnType<typeof logUpdates> | undefined;
  try {
    await node.start();
    shutdown = shutdownSignal();
    updates = logUpdates();
    await shutdown.signalled;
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
  const code = startupErrorCode(error);
  if (!code) {
    const folder = homeFolderFailure(error);
    return folder && `gyblos seller: startup failed: ${folder}\n`;
  }
  const { offer: entry, setting: named } =
    error instanceof NodeError ? error : {};
  const offer = entry === undefined ? '' : ` in [[offers]] entry ${entry + 1}`;
  const setting = named === undefined ? '' : `: ${named}`;
  const help = codeHint(code);
  return `gyblos seller: startup failed${offer}: ${code}${setting}${help ? ` (${help})` : ''}\n`;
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
