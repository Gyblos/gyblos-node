let listeners: Set<() => void> | undefined;
let pressed = false;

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
  pressed = true;
  for (const listener of [...registry()]) listener();
}

export function takeRefreshRequest() {
  const taken = pressed;
  pressed = false;
  return taken;
}
