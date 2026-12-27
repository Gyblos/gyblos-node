import { setTimeout as delay } from 'node:timers/promises';

import { cliE2eChain, type CliE2eChain } from './cli-e2e-chain';
import { CLI_E2E } from './cli-e2e-constants';

export const CLI_E2E_SLOW_PACE = {
  landMs: 2_000,
  finalMs: 13_000,
  replyMs: 150,
} as const;
const FAST_PACE = { landMs: 0, finalMs: 0, replyMs: 0 } as const;

type Pace = typeof CLI_E2E_SLOW_PACE | typeof FAST_PACE;

function pace(chain: CliE2eChain, { landMs, finalMs, replyMs }: Pace) {
  chain.landAfter(landMs);
  chain.finalAfter(finalMs);
  chain.replyAfter(replyMs);
}

export const slowChain = (chain: CliE2eChain) => pace(chain, CLI_E2E_SLOW_PACE);
export const fastChain = (chain: CliE2eChain) => pace(chain, FAST_PACE);

export async function cliE2ePacedChain(now: () => number) {
  const chain = await cliE2eChain(now);
  if (CLI_E2E.slowChain) slowChain(chain);
  return chain;
}

export async function cliE2eAllLanded() {
  if (CLI_E2E.slowChain) await delay(CLI_E2E_SLOW_PACE.landMs);
}
