// Fixed model-lookup IPC authenticates the current window/main frame and arity.
import {
  CATALOG_STATE,
  emptyCatalog,
  validCatalogQuery,
  type NetworkCatalog,
} from '@gyblos/node/catalog-model';

import type { FrameSender, WindowOwner } from '../window-owner';
import { NETWORK_CATALOG_IPC } from './constants';

interface CatalogSession {
  summary(): NetworkCatalog | Promise<NetworkCatalog>;
  lookup(model: string, automatic?: boolean): Promise<NetworkCatalog>;
}
export function createCatalogHandlers(
  session: CatalogSession | null,
  window: WindowOwner,
) {
  const accepts = (event: FrameSender) =>
    session !== null &&
    !window.destroyed() &&
    event.sender === window.contents &&
    event.senderFrame === window.mainFrame();
  return {
    summary: (event: FrameSender, args: readonly unknown[]) =>
      accepts(event) && args.length === 0 && session
        ? session.summary()
        : emptyCatalog(CATALOG_STATE.ERROR),
    lookup: async (
      event: FrameSender,
      args: readonly unknown[],
      automatic = false,
    ) =>
      accepts(event) &&
      args.length === 1 &&
      validCatalogQuery(args[0]) &&
      session
        ? session.lookup(args[0], automatic)
        : emptyCatalog(CATALOG_STATE.ERROR),
  };
}

export function registerCatalogHandlers(
  handle: (
    channel: string,
    handler: (
      event: FrameSender,
      ...args: unknown[]
    ) => NetworkCatalog | Promise<NetworkCatalog>,
  ) => void,
  session: CatalogSession,
  window: WindowOwner,
) {
  const handlers = createCatalogHandlers(session, window);
  handle(NETWORK_CATALOG_IPC.STATUS_CHANNEL, (event, ...args) =>
    handlers.summary(event, args),
  );
  handle(NETWORK_CATALOG_IPC.LOOKUP_CHANNEL, (event, ...args) =>
    handlers.lookup(event, args),
  );
  handle(NETWORK_CATALOG_IPC.AUTO_LOOKUP_CHANNEL, (event, ...args) =>
    handlers.lookup(event, args, true),
  );
}
