// Restarting in place waits for the stopped service to be gone before starting it again: Task Scheduler
// ignores a run while the task still runs (MultipleInstancesPolicy IgnoreNew) and the supervisor answers the
// stop before its process ends; launchd's bootout can return before the agent is torn down, and an
// immediate bootstrap then fails, leaving it unloaded.
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { SERVICE, SERVICE_ERRORS } from './constants';
import { ServiceError } from './service';

const execFileAsync = promisify(execFile);

interface StopLimits {
  waitMs: number;
  pollMs: number;
}
interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}
const REAL_CLOCK: Clock = {
  now: () => performance.now(),
  sleep: (ms) => delay(ms),
};
// launchd gives the daemon ExitTimeOut (stopTimeoutSeconds) to finish its shutdown before killing it, so
// restart waits that long plus room for teardown and the last status probe.
const AGENT_STOP_LIMITS: StopLimits = {
  waitMs:
    (SERVICE.stopTimeoutSeconds + SERVICE.agentStopMarginSeconds) *
    SERVICE.secondMs,
  pollMs: SERVICE.stopPollMs,
};

// Waits, within a bound, until the service no longer reports running.
async function waitUntilStopped(
  running: () => Promise<boolean>,
  limits: StopLimits,
  clock: Clock = REAL_CLOCK,
) {
  const deadline = clock.now() + limits.waitMs;
  while (await running()) {
    if (clock.now() >= deadline)
      throw new ServiceError(SERVICE_ERRORS.COMMAND_FAILED);
    await clock.sleep(limits.pollMs);
  }
}

export const waitForAgentUnload = (
  system: { launchAgentLoaded: (target: string) => Promise<boolean> },
  target: string,
  clock: Clock = REAL_CLOCK,
) =>
  waitUntilStopped(
    () => system.launchAgentLoaded(target),
    AGENT_STOP_LIMITS,
    clock,
  );

// Whether launchd still has the agent loaded; quiet, unlike the commands restart shows. A probe that hangs
// is cut off and counts as still loaded, so the wait keeps its own deadline instead of bootstrapping early.
export async function launchAgentLoaded(target: string) {
  try {
    await execFileAsync('launchctl', ['print', target], {
      encoding: 'utf8',
      timeout: SERVICE.agentProbeMs,
    });
    return true;
  } catch (error) {
    return (error as { killed?: boolean }).killed === true;
  }
}
