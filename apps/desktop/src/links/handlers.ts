import type { SolanaNetwork } from '@gyblos/config/network';

import { SELLER_NODE_ID_PATTERN } from '../constants';
import type { FrameSender } from '../window-owner';
import {
  DESKTOP_LINK_DIAGNOSTICS,
  LINK_URLS,
  type DesktopLinkPhase,
} from './constants';
import { DESKTOP_LINK } from './model';

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]{1,32})?$/;
const LOCAL_IPV4 =
  /^(?:0|10|127)\.\d+\.\d+\.\d+$|^192\.168\.\d+\.\d+$|^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$|^169\.254\.\d+\.\d+$/;
const LOCAL_IPV6 = /^\[(?:::1?\]|::ffff:|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/i;

export function isLocalWebHost(hostname: string) {
  const bare = hostname.toLowerCase().replace(/\.+$/, '');
  const host = bare === '' ? bare : new URL(`http://${bare}`).hostname;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  return host.startsWith('[') ? LOCAL_IPV6.test(host) : LOCAL_IPV4.test(host);
}

export function bugReportUrl(version: string) {
  if (!VERSION.test(version)) return null;
  const query = new URLSearchParams({
    template: LINK_URLS.BUG_TEMPLATE,
    [LINK_URLS.BUG_VERSION_FIELD]: LINK_URLS.BUG_VERSION_PREFIX + version,
  });
  return LINK_URLS.BUG_REPORT + '?' + query.toString();
}
function webAddress(value: unknown) {
  if (typeof value !== 'string' || value.includes('\\')) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'https:' || url.protocol === 'http:') &&
      url.username === '' &&
      url.password === ''
      ? url.href
      : null;
  } catch {
    return null;
  }
}
function explorerUrl(path: string, network: SolanaNetwork | null) {
  const url = LINK_URLS.EXPLORER + path;
  if (!network) return url;
  return (
    url + '?' + new URLSearchParams({ [LINK_URLS.NETWORK_PARAM]: network })
  );
}
export function desktopLinkUrl(
  kind: unknown,
  value: unknown,
  network: SolanaNetwork | null,
) {
  if (kind === DESKTOP_LINK.SELLER)
    return typeof value === 'string' && SELLER_NODE_ID_PATTERN.test(value)
      ? explorerUrl(LINK_URLS.SELLERS_PATH + value, network)
      : null;
  if (kind === DESKTOP_LINK.ADDRESS)
    return typeof value === 'string' && ADDRESS.test(value)
      ? explorerUrl(LINK_URLS.ADDRESSES_PATH + value, network)
      : null;
  if (kind === DESKTOP_LINK.EXTERNAL) return webAddress(value);
  if (value !== undefined) return null;
  if (kind === DESKTOP_LINK.CLOSE_DOCS) return LINK_URLS.CLOSE_DOCS;
  if (kind === DESKTOP_LINK.CHANNELS_DOCS) return LINK_URLS.CHANNELS_DOCS;
  return null;
}
export function desktopLinkHandlers(ports: {
  accepts(event: FrameSender): boolean;
  version(): string;
  network(): SolanaNetwork;
  open(url: string): Promise<void>;
  failed(phase: DesktopLinkPhase): void;
}) {
  const open = async (url: string | null, phase: DesktopLinkPhase) => {
    if (!url) return false;
    try {
      await ports.open(url);
      return true;
    } catch {
      ports.failed(phase);
      return false;
    }
  };
  return {
    open(event: FrameSender, args: readonly unknown[]) {
      const [kind, value] = args;
      if (!ports.accepts(event) || args.length < 1 || args.length > 2)
        return Promise.resolve(false);
      return open(
        desktopLinkUrl(kind, value, ports.network()),
        DESKTOP_LINK_DIAGNOSTICS.phases.OPEN,
      );
    },
    reportBug(event: FrameSender, args: readonly unknown[]) {
      if (!ports.accepts(event) || args.length) return Promise.resolve(false);
      return open(
        bugReportUrl(ports.version()),
        DESKTOP_LINK_DIAGNOSTICS.phases.REPORT_BUG,
      );
    },
  };
}
