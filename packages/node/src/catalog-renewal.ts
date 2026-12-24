import type { BuyerSellerChoice as CatalogSellerChoice } from '@gyblos/protocol/buyer-api';

import { NETWORK_CATALOG } from './catalog-constants';

export function freshUntil(now: number, until: number) {
  return now < until && now >= until - NETWORK_CATALOG.REFRESH_MS;
}

export function listedTwice() {
  let latest: ReadonlySet<string> = new Set();
  let earlier: ReadonlySet<string> = new Set();
  let whole = true;
  let complete = 0;
  return {
    complete: () => complete,
    read(listed: ReadonlySet<string>, truncated: boolean) {
      earlier = whole ? latest : new Set([...latest, ...earlier]);
      latest = listed;
      whole = !truncated;
      if (whole) complete += 1;
    },
    either: () => new Set([...latest, ...earlier]),
  };
}

interface Renewed {
  until: number;
  retryAt: number;
  offers: Map<string, CatalogSellerChoice>;
  done: Promise<void>;
}

export function renewalReader(
  read: (
    query: string,
    offers: Map<string, CatalogSellerChoice>,
  ) => Promise<unknown>,
  now: () => number,
) {
  const renewed = new Map<string, Renewed>();
  const start = (query: string) => {
    const offers = new Map<string, CatalogSellerChoice>();
    const next = {
      until: now() + NETWORK_CATALOG.REFRESH_MS,
      retryAt: now() + NETWORK_CATALOG.RETRY_MS,
      offers,
      done: read(query, offers).then(
        () => undefined,
        () => undefined,
      ),
    };
    renewed.delete(query);
    renewed.set(query, next);
    for (const old of [...renewed.keys()].slice(0, -NETWORK_CATALOG.MAX_MODELS))
      renewed.delete(old);
    return next;
  };
  const live = ({ offers }: Renewed, id: string) => {
    const choice = offers.get(id);
    return choice && choice.expiresAt > now() ? { ...choice } : undefined;
  };
  return async function renew(
    query: string,
    id: string,
  ): Promise<CatalogSellerChoice | undefined> {
    const held = renewed.get(query);
    if (held && freshUntil(now(), held.until)) {
      await held.done;
      const found = live(held, id);
      if (found || (!held.offers.has(id) && now() < held.retryAt)) return found;
      if (renewed.get(query) !== held) return renew(query, id);
    }
    const next = start(query);
    await next.done;
    return live(next, id);
  };
}
