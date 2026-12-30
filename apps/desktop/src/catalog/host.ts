// Hosts anonymous read-only discovery in an ephemeral session; renderer networking stays denied.
import { ipcMain, session, type BrowserWindow } from 'electron';

import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import { buyerTransport, type SolanaNetwork } from '@gyblos/config/network';
import {
  createCatalogSession,
  createOfferResolver,
} from '@gyblos/node/catalog-session';

import { NETWORK_CATALOG_IPC } from './constants';
import { registerCatalogHandlers } from './handlers';
import { shownListings } from './shown-listings';

export function registerNetworkCatalog(
  window: BrowserWindow | undefined,
  signal: AbortSignal,
  initial: SolanaNetwork,
) {
  const isolated = session.fromPartition(NETWORK_CATALOG_IPC.PARTITION, {
    cache: false,
  });
  const indexEndpoint = (network: SolanaNetwork) =>
    new URL(`${DISCOVERY_INDEX_URLS[network]}/sellers`);
  const endpoint = indexEndpoint(initial);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest(
    { urls: ['<all_urls>'] },
    (details, callback) => {
      const target = new URL(details.url);
      callback({
        cancel:
          target.origin !== endpoint.origin ||
          (target.pathname !== endpoint.pathname &&
            target.pathname !==
              endpoint.pathname.replace(/sellers$/, 'models')),
      });
    },
  );
  const createSession = () =>
    createCatalogSession(
      (url, init) =>
        isolated.fetch(url, {
          ...init,
          credentials: 'omit',
          cache: 'no-store',
        }),
      Date.now,
      signal,
      (record) => console.error(JSON.stringify(record)),
      initial,
      buyerTransport(process.env),
    );
  const catalog = createSession();
  const search = createSession();
  const resolve = createOfferResolver(catalog, search);
  const shown = shownListings(Date.now, catalog.profiles.allows);
  if (window)
    registerCatalogHandlers(
      (channel, handler) => ipcMain.handle(channel, handler),
      {
        summary: () => catalog.browse().then(shown),
        lookup: (model, automatic) =>
          search.lookup(model, automatic).then(shown),
      },
      {
        contents: window.webContents,
        mainFrame: () => window.webContents.mainFrame,
        destroyed: () => window.isDestroyed(),
      },
    );
  return {
    current: (offerId: string) => resolve(offerId),
    listedSellers: () => catalog.sellers(),
  };
}
