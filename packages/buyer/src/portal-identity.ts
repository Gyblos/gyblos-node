import type { IncomingHttpHeaders } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';

import {
  PORTAL_ADDRESS_MODES,
  PORTAL_LIMITS,
  type PortalAddressMode,
} from './portal/constants';

export function portalAddress(
  headers: IncomingHttpHeaders,
  mode: PortalAddressMode,
) {
  const value =
    mode === PORTAL_ADDRESS_MODES.CLOUDFLARE
      ? headers['cf-connecting-ip']
      : headers['x-forwarded-for'];
  if (typeof value !== 'string') return undefined;
  const address = (
    mode === PORTAL_ADDRESS_MODES.FORWARDED ? value.split(',').at(-1) : value
  )?.trim();
  if (!address || address.includes('%')) return undefined;
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return undefined;
  const canonical = new URL('http://[' + address + ']').hostname.slice(1, -1);
  const [left, right] = canonical.split('::');
  const first = left ? left.split(':') : [];
  const last = right ? right.split(':') : [];
  const groups = [
    ...first,
    ...Array<string>(
      PORTAL_LIMITS.ipv6Groups - first.length - last.length,
    ).fill('0'),
    ...last,
  ];
  return groups.slice(0, PORTAL_LIMITS.prefixGroups).join(':') + '::/64';
}
