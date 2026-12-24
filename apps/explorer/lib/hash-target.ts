export function hashTarget(hash: string): string | null {
  try {
    return decodeURIComponent(hash.replace(/^#/, '')) || null;
  } catch {
    return null;
  }
}

export function pageScrollTarget(url: URL, inPlaceHref: string | null) {
  return url.href === inPlaceHref ? null : hashTarget(url.hash);
}
