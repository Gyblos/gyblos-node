interface PinnedPolicy {
  session?: object;
  routing?: { allowPinnedFallback?: boolean };
}

export function pinnedFallback(config: PinnedPolicy) {
  return (
    config.session !== undefined && config.routing?.allowPinnedFallback === true
  );
}
