import { DESKTOP, WINDOW_PLATFORM } from './constants';

const SWITCH_PREFIXES = ['-', '--'];
const WINDOWS_SWITCH_PREFIX = '/';
const MAX_ECHO = 80;
const PROCESS_SERIAL = /^-psn_[0-9_]+$/;

export const DESKTOP_SWITCHES = [DESKTOP.SMOKE_FLAG] as const;

function isSwitch(argument: string, platform: string) {
  const prefixes =
    platform === WINDOW_PLATFORM.WINDOWS
      ? [...SWITCH_PREFIXES, WINDOWS_SWITCH_PREFIX]
      : SWITCH_PREFIXES;
  return prefixes.some(
    (prefix) =>
      argument.startsWith(prefix) &&
      argument.slice(prefix.length).replace(/^-+/, '').length > 0,
  );
}

export function unexpectedSwitch(
  argv: readonly string[],
  platform: string = process.platform,
): string | null {
  return (
    argv
      .map((argument) => argument.trim())
      .filter(
        (argument) =>
          isSwitch(argument, platform) &&
          !DESKTOP_SWITCHES.some((allowed) => allowed === argument) &&
          !PROCESS_SERIAL.test(argument),
      )[0] ?? null
  );
}

export function refusedSwitch(argv: readonly string[], packaged: boolean) {
  return packaged ? unexpectedSwitch(argv) : null;
}

export function refusalMessage(argument: string) {
  const shown = argument.slice(0, MAX_ECHO).replace(/[^\x20-\x7e]/g, '?');
  return `Gyblos refuses the command-line switch "${shown}". This build accepts only ${DESKTOP_SWITCHES.join(', ')}.`;
}
