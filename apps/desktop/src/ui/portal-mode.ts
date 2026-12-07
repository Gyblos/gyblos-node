export const APP_MODE = {
  SOLO: 'solo',
  PORTAL: 'portal',
} as const;
export type AppMode = (typeof APP_MODE)[keyof typeof APP_MODE];
export function portalModeOptions(enabled: boolean): AppMode[] {
  return enabled ? [APP_MODE.SOLO, APP_MODE.PORTAL] : [];
}
export function resolveAppMode(enabled: boolean, selected: AppMode): AppMode {
  return enabled ? selected : APP_MODE.SOLO;
}
