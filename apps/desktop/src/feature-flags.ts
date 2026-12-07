import { DESKTOP_FEATURE } from './constants';

export { DESKTOP_FEATURE } from './constants';

export function desktopPortalSharingEnabled(
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): boolean {
  return environment[DESKTOP_FEATURE.PORTAL_SHARING] === '1';
}

export function desktopPortalRegistration<T>(
  enabled: boolean,
  register: () => T,
): T | null {
  return enabled ? register() : null;
}
