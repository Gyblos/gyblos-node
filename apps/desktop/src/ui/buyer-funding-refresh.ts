const listeners = new Set<() => void>();

export function subscribeBuyerFundingRefresh(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function requestBuyerFundingRefresh() {
  for (const listener of [...listeners]) listener();
}
