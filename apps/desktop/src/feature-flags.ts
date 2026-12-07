import { DESKTOP_FEATURE } from './constants';

export { DESKTOP_FEATURE } from './constants';

export function desktopPortalEnabled(
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): boolean {
  return environment[DESKTOP_FEATURE.PORTAL] === '1';
}

export function desktopPortalRegistration<T>(
  enabled: boolean,
  register: () => T,
): T | null {
  return enabled ? register() : null;
}
