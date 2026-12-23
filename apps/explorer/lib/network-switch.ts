import { CHAIN_TXS, CHANNEL_PATH, NETWORK, PAGES, PAGING } from './constants';
import { directoryHref, readQuery } from './paging';

const NETWORK_CURSORS = [
  NETWORK.param,
  CHAIN_TXS.param,
  ...Object.values(PAGING.params),
];

export const networkSwitchPath = (pathname: string) =>
  pathname.startsWith(`${CHANNEL_PATH}/`)
    ? PAGES.transactions
    : ([PAGES.transactions, PAGES.sellers, PAGES.models].find((page) =>
        pathname.startsWith(`${page}/`),
      ) ?? null);

export function networkSwitchHref(pathname: string, search: URLSearchParams) {
  const list = networkSwitchPath(pathname);
  if (list === PAGES.models || list === PAGES.sellers)
    return directoryHref(list, readQuery(search, pathname));
  if (list) return list;
  const kept = new URLSearchParams(search);
  for (const name of NETWORK_CURSORS) kept.delete(name);
  if (kept.size === search.size) return null;
  return kept.size ? `${pathname}?${kept.toString()}` : pathname;
}
