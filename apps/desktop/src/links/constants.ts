import { DIAGNOSTIC_LEVELS } from '@gyblos/runtime/constants';

export const LINK_URLS = {
  EXPLORER: 'https://explorer.gyblos.com',
  SELLERS_PATH: '/sellers/',
  ADDRESSES_PATH: '/addresses/',
  NETWORK_PARAM: 'network',
  CLOSE_DOCS:
    'https://docs.gyblos.com/en/buyers/payment-channel-settings#close-a-channel',
  CHANNELS_DOCS: 'https://docs.gyblos.com/en/buyers/desktop-app#channels',
  BUG_REPORT: 'https://github.com/Gyblos/gyblos-node/issues/new',
  BUG_TEMPLATE: 'bug_report.yml',
  BUG_VERSION_FIELD: 'revision',
  BUG_VERSION_PREFIX: 'Gyblos desktop ',
} as const;
export const DESKTOP_LINK_DIAGNOSTICS = {
  component: 'desktop-links',
  operation: 'open',
  phases: { OPEN: 'open', REPORT_BUG: 'report-bug' },
  code: 'LINK_OPEN_FAILED',
  level: DIAGNOSTIC_LEVELS.WARN,
} as const;
export type DesktopLinkPhase =
  (typeof DESKTOP_LINK_DIAGNOSTICS.phases)[keyof typeof DESKTOP_LINK_DIAGNOSTICS.phases];
