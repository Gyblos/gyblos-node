import type { ReactNode } from 'react';

type MarkdownCacheEntry = {
  source: string;
  rendered: ReactNode;
};

let entries: WeakMap<object, MarkdownCacheEntry> | null = null;

function cache() {
  entries ??= new WeakMap();
  return entries;
}

export function cachedMarkdownRender(
  key: object,
  source: string,
  streaming: boolean,
  create: (source: string) => ReactNode,
): ReactNode {
  if (streaming) return create(source);
  const cacheEntries = cache();
  const cached = cacheEntries.get(key);
  if (cached?.source === source) return cached.rendered;
  const rendered = create(source);
  cacheEntries.set(key, { source, rendered });
  return rendered;
}
