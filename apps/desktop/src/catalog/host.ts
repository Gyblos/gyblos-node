// Hosts anonymous read-only discovery in an ephemeral session; renderer networking stays denied.
import { ipcMain, session, type BrowserWindow } from 'electron';

import { DISCOVERY_INDEX_URLS } from '@gyblos/config/discovery';
import type { SolanaNetwork } from '@gyblos/config/network';
import {
  createCatalogSession,
  createOfferResolver,
} from '@gyblos/node/catalog-session';

import { NETWORK_CATALOG_IPC } from './constants';
import { registerCatalogHandlers } from './handlers';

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
  let endpoint = indexEndpoint(initial);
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
  const open = (network: SolanaNetwork) => {
    const controller = new AbortController();
    const scope = AbortSignal.any([signal, controller.signal]);
    const createSession = () =>
      createCatalogSession(
        (url, init) =>
          isolated.fetch(url, {
            ...init,
            credentials: 'omit',
            cache: 'no-store',
          }),
        Date.now,
        scope,
        (record) => console.error(JSON.stringify(record)),
        network,
      );
    const catalog = createSession();
    const search = createSession();
    return {
      controller,
      catalog,
      search,
      resolve: createOfferResolver(catalog, search),
    };
  };
  let current = open(initial);
  if (window)
    registerCatalogHandlers(
      (channel, handler) => ipcMain.handle(channel, handler),
      {
        summary: () => current.catalog.browse(),
        lookup: (model, automatic) => current.search.lookup(model, automatic),
      },
      {
        contents: window.webContents,
        mainFrame: () => window.webContents.mainFrame,
        destroyed: () => window.isDestroyed(),
      },
    );
  return {
    current: (offerId: string) => current.resolve(offerId),
    listedSellers: () => current.catalog.sellers(),
    select(network: SolanaNetwork) {
      current.controller.abort();
      endpoint = indexEndpoint(network);
      current = open(network);
    },
  };
}
