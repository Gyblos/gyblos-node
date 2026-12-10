import { DESKTOP } from './constants';

const SWITCH_PREFIX = '--';
const MAX_ECHO = 80;

export const DESKTOP_SWITCHES = [DESKTOP.SMOKE_FLAG] as const;

export function unexpectedSwitch(argv: readonly string[]): string | null {
  return (
    argv.filter(
      (argument) =>
        argument.startsWith(SWITCH_PREFIX) &&
        argument.length > SWITCH_PREFIX.length &&
        !DESKTOP_SWITCHES.some((allowed) => allowed === argument),
    )[0] ?? null
  );
}

export function refusalMessage(argument: string) {
  const shown = argument.slice(0, MAX_ECHO).replace(/[^\x20-\x7e]/g, '?');
  return `Gyblos refuses the command-line switch "${shown}". This build accepts only ${DESKTOP_SWITCHES.join(', ')}.`;
}
