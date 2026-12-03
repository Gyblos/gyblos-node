interface PinnedPolicy {
  session?: { totalDepositAtomic?: string };
  routing?: { allowPinnedFallback?: boolean };
}

export function pinnedFallback(config: PinnedPolicy) {
  return (
    config.session?.totalDepositAtomic !== undefined &&
    config.routing?.allowPinnedFallback === true
  );
}
