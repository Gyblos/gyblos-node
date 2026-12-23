const FAVORITES_KEY = 'gyblos-favorite-models';

export function savedFavorites(): ReadonlySet<string> {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(FAVORITES_KEY) ?? '[]',
    );
    return new Set(
      Array.isArray(stored)
        ? stored.filter((name): name is string => typeof name === 'string')
        : [],
    );
  } catch {
    return new Set();
  }
}

export function toggleSavedFavorite(name: string): ReadonlySet<string> {
  const next = new Set(savedFavorites());
  if (!next.delete(name)) next.add(name);
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify([...next]));
  } catch {
    return next;
  }
  return next;
}
