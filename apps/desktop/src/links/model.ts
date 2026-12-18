export const DESKTOP_LINK = {
  SELLER: 'seller',
  ADDRESS: 'address',
  CLOSE_DOCS: 'close-docs',
  CHANNELS_DOCS: 'channels-docs',
  EXTERNAL: 'external',
} as const;
export type DesktopLink = (typeof DESKTOP_LINK)[keyof typeof DESKTOP_LINK];
export const DESKTOP_LINKS = {
  OPEN_CHANNEL: 'desktop:open-link',
  REPORT_BUG_CHANNEL: 'desktop:report-bug',
  REPORT_BUG_LABEL: 'Report a bug on GitHub',
} as const;
declare global {
  interface Window {
    desktopLinks?: {
      open(kind: DesktopLink, value?: string): Promise<boolean>;
      reportBug(): Promise<boolean>;
    };
  }
}
