// Restarting in place waits for the stopped service to be gone before starting it again: Task Scheduler
// ignores a run while the task still runs (MultipleInstancesPolicy IgnoreNew) and the supervisor answers the
// stop before its process ends; launchd's bootout can return before the agent is torn down, and an
// immediate bootstrap then fails, leaving it unloaded.
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

import { SERVICE, SERVICE_ERRORS } from './constants';
import { ServiceError } from './service';
import type { WindowsStopOptions } from './service-run';
import { taskName } from './service-windows';

const execFileAsync = promisify(execFile);

// The task's state from PowerShell, whose ScheduledTask State names are the same in every Windows language.
// The task name is a constant prefix and a hex digest, so it needs no quoting beyond single quotes.
export type WindowsTaskState =
  (typeof SERVICE.taskStates)[keyof typeof SERVICE.taskStates];

export async function windowsTaskState(
  task: string,
  timeoutMs: number = SERVICE.taskStateProbeMs,
): Promise<WindowsTaskState> {
  const separator = task.lastIndexOf('\\');
  const folder = task.slice(0, separator);
  const name = task.slice(separator + 1);
  const { stdout } = await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `(Get-ScheduledTask -TaskPath '\\${folder}\\' -TaskName '${name}').State`,
    ],
    { windowsHide: true, encoding: 'utf8', timeout: timeoutMs },
  );
  return windowsTaskStateValue(stdout.trim());
}

export function windowsTaskStateValue(state: string): WindowsTaskState {
  if (state === SERVICE.taskStates.running) return state;
  if (state === SERVICE.taskStates.queued) return state;
  if (state === SERVICE.taskStates.ready) return state;
  if (state === SERVICE.taskStates.disabled) return state;
  throw new ServiceError(SERVICE_ERRORS.COMMAND_FAILED);
}

const taskOccupied = (state: WindowsTaskState) =>
  state === SERVICE.taskStates.running || state === SERVICE.taskStates.queued;

const taskGone = (state: WindowsTaskState) =>
  state === SERVICE.taskStates.ready || state === SERVICE.taskStates.disabled;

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
const TASK_STOP_LIMITS: StopLimits = {
  waitMs: SERVICE.taskStopWaitMs,
  pollMs: SERVICE.taskStopPollMs,
};
// launchd gives the daemon ExitTimeOut (stopTimeoutSeconds) to finish its shutdown before killing it, so
// restart waits that long plus room for teardown and the last status probe.
const AGENT_STOP_LIMITS: StopLimits = {
  waitMs:
    (SERVICE.stopTimeoutSeconds + SERVICE.agentStopMarginSeconds) *
    SERVICE.secondMs,
  pollMs: SERVICE.taskStopPollMs,
};

type WindowsStopSystem = {
  accountHome: string;
  stopWindowsService: (
    home: string,
    options?: WindowsStopOptions,
  ) => Promise<boolean>;
  windowsTaskState: (task: string) => Promise<WindowsTaskState>;
};

export type WindowsStopOutcome =
  (typeof SERVICE.stopOutcomes)[keyof typeof SERVICE.stopOutcomes];

export async function stopWindowsSupervisor(
  system: WindowsStopSystem,
  home: string,
): Promise<WindowsStopOutcome> {
  if (await system.stopWindowsService(home).catch(() => false))
    return SERVICE.stopOutcomes.confirmed;
  const state = await system
    .windowsTaskState(taskName(system.accountHome))
    .catch(() => undefined);
  if (state !== SERVICE.taskStates.running) return SERVICE.stopOutcomes.none;
  return (await system
    .stopWindowsService(home, {
      trustMissingLockPipe: true,
    })
    .catch(() => false))
    ? SERVICE.stopOutcomes.legacySignaled
    : SERVICE.stopOutcomes.none;
}

export async function windowsSupervisorStopped(
  system: WindowsStopSystem,
  home: string,
  clock: Clock = REAL_CLOCK,
) {
  const outcome = await stopWindowsSupervisor(system, home).catch(
    () => SERVICE.stopOutcomes.none,
  );
  const task = taskName(system.accountHome);
  if (outcome !== SERVICE.stopOutcomes.none) {
    try {
      await waitForTaskStop(system, task, undefined, clock);
      return true;
    } catch {
      return false;
    }
  }
  const state = await system.windowsTaskState(task).catch(() => undefined);
  return state !== undefined && taskGone(state);
}

export async function stopWindowsForRemoval(
  system: WindowsStopSystem,
  home: string,
  output: { stderr: (text: string) => void },
) {
  if (await windowsSupervisorStopped(system, home)) return;
  output.stderr(`schtasks /End /TN "${taskName(system.accountHome)}"\n`);
  throw new ServiceError(SERVICE_ERRORS.UNINSTALL_INCOMPLETE);
}

// Waits, within a bound, until the service no longer reports running.
export async function waitUntilStopped(
  running: () => Promise<boolean>,
  limits: StopLimits = TASK_STOP_LIMITS,
  clock: Clock = REAL_CLOCK,
) {
  const deadline = clock.now() + limits.waitMs;
  while (await running()) {
    if (clock.now() >= deadline)
      throw new ServiceError(SERVICE_ERRORS.COMMAND_FAILED);
    await clock.sleep(limits.pollMs);
  }
}

export const waitForTaskStop = (
  system: { windowsTaskState: (task: string) => Promise<WindowsTaskState> },
  task: string,
  limits: StopLimits = TASK_STOP_LIMITS,
  clock: Clock = REAL_CLOCK,
) =>
  waitUntilStopped(
    async () => taskOccupied(await system.windowsTaskState(task)),
    limits,
    clock,
  );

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
