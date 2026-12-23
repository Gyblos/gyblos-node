interface PinnedPolicy {
  session?: object;
  pinnedNodeId?: string;
  routing?: { allowPinnedFallback?: boolean };
}

export function pinnedFallback(config: PinnedPolicy) {
  return (
    config.session !== undefined && config.routing?.allowPinnedFallback === true
  );
}

export function unpinned<
  Route extends { pinnedNodeId?: string; waitingFor?: string },
>(config: PinnedPolicy, nodeId: string, route: Route): Route {
  const kept =
    config.pinnedNodeId === nodeId
      ? !pinnedFallback(config)
      : route.waitingFor !== nodeId;
  return kept
    ? route
    : { ...route, pinnedNodeId: undefined, waitingFor: undefined };
}
