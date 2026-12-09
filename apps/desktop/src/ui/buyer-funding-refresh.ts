let listeners: Set<() => void> | undefined;

function registry() {
  listeners ??= new Set();
  return listeners;
}

export function subscribeBuyerFundingRefresh(listener: () => void) {
  const set = registry();
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

export function requestBuyerFundingRefresh() {
  for (const listener of [...registry()]) listener();
}
