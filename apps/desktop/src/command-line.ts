import { DESKTOP } from './constants';

const SWITCH_PREFIX = '-';
const MAX_ECHO = 80;
const PROCESS_SERIAL = /^-psn_[0-9_]+$/;

export const DESKTOP_SWITCHES = [DESKTOP.SMOKE_FLAG] as const;

function isSwitch(argument: string) {
  return (
    argument.startsWith(SWITCH_PREFIX) &&
    argument.slice(SWITCH_PREFIX.length).replace(/^-+/, '').length > 0
  );
}

export function unexpectedSwitch(argv: readonly string[]): string | null {
  return (
    argv.filter(
      (argument) =>
        isSwitch(argument) &&
        !DESKTOP_SWITCHES.some((allowed) => allowed === argument) &&
        !PROCESS_SERIAL.test(argument),
    )[0] ?? null
  );
}

export function refusalMessage(argument: string) {
  const shown = argument.slice(0, MAX_ECHO).replace(/[^\x20-\x7e]/g, '?');
  return `Gyblos refuses the command-line switch "${shown}". This build accepts only ${DESKTOP_SWITCHES.join(', ')}.`;
}
