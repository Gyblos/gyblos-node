import type { StaticControlSeller } from './selection-config';

export interface RefreshWork {
  snapshot(signal: AbortSignal): Promise<boolean>;
  identity?(signal: AbortSignal): Promise<boolean>;
}
export interface SelectionRefresh {
  begin(): () => void;
  used(seller: StaticControlSeller, work: RefreshWork): void;
  tick(): Promise<void>;
  close(): Promise<void>;
}
export function createSelectionRefresh(
  _now: () => number = Date.now,
): SelectionRefresh {
  return {
    begin: () => () => {},
    used: () => {},
    tick: async () => {},
    close: async () => {},
  };
}
