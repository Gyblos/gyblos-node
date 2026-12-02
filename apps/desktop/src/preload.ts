// Exposes fixed probe, public wallet status/copy and bounded setup/backup interactions; no signing or raw IPC.
import { contextBridge, ipcRenderer } from 'electron';

import { parseActivityResult } from './activity-model';
import { NETWORK_CATALOG, parseNetworkCatalog } from './catalog/model';
import {
  parseChatArchiveLoad,
  parseChatArchiveStatus,
} from './chat-archive-model';
import {
  CHAT_STORAGE,
  DESKTOP,
  DESKTOP_ACTIVITY,
  DESKTOP_UPDATE,
  STARTUP_PROGRESS,
} from './constants';
import { FUNDING, parseBuyerFunding } from './funding/model';
import { parseDesktopNetwork } from './network-model';
import { DESKTOP_NETWORK } from './network/model';
import { LOCAL_NODE, parseLocalNodeState } from './node-status';
import { parsePaymentReferences } from './payment-reference-model';
import {
  DESKTOP_PAYPAL_AGENT,
  parsePaypalAgentResult,
} from './paypal-agent-model';
import { DESKTOP_PAYPAL, parsePaypalResult } from './paypal-model';
import { parseProbeResult } from './probe-model';
import { parseRecoveryChannels } from './recovery-model';
import { DESKTOP_RECOVERY } from './recovery/constants';
import { parseStartupProgress } from './startup-progress';
import {
  parseUsdcApiSecret,
  parseUsdcApiState,
  USDC_API,
} from './usdc-api-model';
import { BACKUP_FLOW, parseBackupResult } from './wallet/backup-flow-model';
import { parseWalletSummary, WALLET } from './wallet/model';
import {
  parseWalletCollection,
  parseWalletSettingsResult,
  WALLET_SETTINGS,
} from './wallet/settings-model';
import { windowPlatform } from './window-chrome';
import {
  DESKTOP_X402,
  parseX402Progress,
  parseX402Result,
  type X402Progress,
} from './x402-model';

contextBridge.exposeInMainWorld('desktopWindow', {
  platform: windowPlatform(process.platform),
});

contextBridge.exposeInMainWorld('desktopStartup', {
  status: async () =>
    parseStartupProgress(
      await ipcRenderer.invoke(STARTUP_PROGRESS.STATUS_CHANNEL),
    ),
  onProgress: (listener: (percentage: number) => void) => {
    const receive = (_event: unknown, input: unknown) => {
      const percentage = parseStartupProgress(input);
      if (percentage !== null) listener(percentage);
    };
    ipcRenderer.on(STARTUP_PROGRESS.CHANGED_CHANNEL, receive);
    return () =>
      ipcRenderer.removeListener(STARTUP_PROGRESS.CHANGED_CHANNEL, receive);
  },
});

contextBridge.exposeInMainWorld('desktopConversations', {
  load: async () =>
    parseChatArchiveLoad(await ipcRenderer.invoke(CHAT_STORAGE.LOAD_CHANNEL)),
  save: async (request: unknown) =>
    parseChatArchiveStatus(
      await ipcRenderer.invoke(CHAT_STORAGE.SAVE_CHANNEL, request),
    ),
  status: async () =>
    parseChatArchiveStatus(
      await ipcRenderer.invoke(CHAT_STORAGE.STATUS_CHANNEL),
    ),
});
contextBridge.exposeInMainWorld('desktopUsdcApiKeys', {
  run: async (request: unknown) =>
    parseUsdcApiState(await ipcRenderer.invoke(USDC_API.CHANNEL, request)),
  reveal: async (request: unknown) =>
    parseUsdcApiSecret(
      await ipcRenderer.invoke(USDC_API.REVEAL_CHANNEL, request),
    ),
});
contextBridge.exposeInMainWorld('desktopFunding', {
  balance: async (offerId?: string) =>
    parseBuyerFunding(
      await ipcRenderer.invoke(
        FUNDING.balance,
        ...(offerId === undefined ? [] : [offerId]),
      ),
    ),
  copyAddress: async (payer: string) =>
    (await ipcRenderer.invoke(FUNDING.copy, payer)) === true,
  openFaucet: async (payer: string) =>
    (await ipcRenderer.invoke(FUNDING.faucet, payer)) === true,
});
contextBridge.exposeInMainWorld('desktopNetwork', {
  current: async () => {
    const network = parseDesktopNetwork(
      await ipcRenderer.invoke(DESKTOP_NETWORK.CURRENT_CHANNEL),
    );
    if (!network) throw new Error('Network unavailable');
    return { network };
  },
  select: async (network: unknown) =>
    (await ipcRenderer.invoke(DESKTOP_NETWORK.SELECT_CHANNEL, network)) ===
    true,
});
contextBridge.exposeInMainWorld('desktopRecovery', {
  list: async () =>
    parseRecoveryChannels(
      await ipcRenderer.invoke(DESKTOP_RECOVERY.LIST_CHANNEL),
    ),
  start: async (channelId: unknown, expectedPayer: unknown) =>
    parseRecoveryChannels([
      await ipcRenderer.invoke(
        DESKTOP_RECOVERY.START_CHANNEL,
        channelId,
        expectedPayer,
      ),
    ])?.[0] ?? null,
  openTransaction: async (channelId: unknown) =>
    (await ipcRenderer.invoke(DESKTOP_RECOVERY.OPEN_CHANNEL, channelId)) ===
    true,
});
contextBridge.exposeInMainWorld('desktopX402', {
  run: async (request: unknown) =>
    parseX402Result(await ipcRenderer.invoke(DESKTOP_X402.CHANNEL, request)),
  onProgress: (listener: (value: X402Progress) => void) => {
    const receive = (_event: unknown, input: unknown) => {
      const value = parseX402Progress(input);
      if (value) listener(value);
    };
    ipcRenderer.on(DESKTOP_X402.PROGRESS_CHANNEL, receive);
    return () =>
      ipcRenderer.removeListener(DESKTOP_X402.PROGRESS_CHANNEL, receive);
  },
});

contextBridge.exposeInMainWorld('desktopActivity', {
  copyReference: async (sessionId: string) =>
    (await ipcRenderer.invoke(
      DESKTOP_ACTIVITY.COPY_REFERENCE_CHANNEL,
      sessionId,
    )) === true,
  references: async () =>
    parsePaymentReferences(
      await ipcRenderer.invoke(DESKTOP_ACTIVITY.REFERENCES_CHANNEL),
    ),
  summary: async () =>
    parseActivityResult(await ipcRenderer.invoke(DESKTOP_ACTIVITY.CHANNEL)),
});

contextBridge.exposeInMainWorld('desktopCatalog', {
  summary: async () =>
    parseNetworkCatalog(
      await ipcRenderer.invoke(NETWORK_CATALOG.STATUS_CHANNEL),
    ),
  lookupAuto: async (model: unknown) =>
    parseNetworkCatalog(
      await ipcRenderer.invoke(NETWORK_CATALOG.AUTO_LOOKUP_CHANNEL, model),
    ),
  lookup: async (model: unknown) =>
    parseNetworkCatalog(
      await ipcRenderer.invoke(NETWORK_CATALOG.LOOKUP_CHANNEL, model),
    ),
});

contextBridge.exposeInMainWorld('desktopNode', {
  summary: async () =>
    parseLocalNodeState(await ipcRenderer.invoke(LOCAL_NODE.STATUS_CHANNEL)),
  retry: async () =>
    parseLocalNodeState(await ipcRenderer.invoke(LOCAL_NODE.RETRY_CHANNEL)),
});

contextBridge.exposeInMainWorld('desktopPaypal', {
  run: async (request: unknown) =>
    parsePaypalResult(
      await ipcRenderer.invoke(DESKTOP_PAYPAL.CHANNEL, request),
    ),
  onReturn: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on(DESKTOP_PAYPAL.RETURN_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(DESKTOP_PAYPAL.RETURN_CHANNEL, handler);
    };
  },
  onCancel: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on(DESKTOP_PAYPAL.CANCEL_CHANNEL, handler);
    return () => {
      ipcRenderer.removeListener(DESKTOP_PAYPAL.CANCEL_CHANNEL, handler);
    };
  },
});

contextBridge.exposeInMainWorld('desktopPaypalAgent', {
  run: async (request: unknown) =>
    parsePaypalAgentResult(
      await ipcRenderer.invoke(DESKTOP_PAYPAL_AGENT.CHANNEL, request),
    ),
  copy: async (request: unknown) =>
    (await ipcRenderer.invoke(DESKTOP_PAYPAL_AGENT.COPY_CHANNEL, request)) ===
    true,
});

contextBridge.exposeInMainWorld('desktopProbe', {
  run: async () => parseProbeResult(await ipcRenderer.invoke(DESKTOP.CHANNEL)),
});
contextBridge.exposeInMainWorld('desktopWallet', {
  activate: async () =>
    parseWalletCollection(
      await ipcRenderer.invoke(WALLET_SETTINGS.ACTIVATE_CHANNEL),
    ),
  collection: async () =>
    parseWalletCollection(
      await ipcRenderer.invoke(WALLET_SETTINGS.COLLECTION_CHANNEL),
    ),
  manage: async (request: unknown) =>
    parseWalletSettingsResult(
      await ipcRenderer.invoke(WALLET_SETTINGS.CHANNEL, request),
    ),
  copyAddress: async (address: unknown) =>
    (await ipcRenderer.invoke(WALLET.COPY_CHANNEL, address)) === true,
  backup: async (request: unknown) =>
    parseBackupResult(await ipcRenderer.invoke(BACKUP_FLOW.CHANNEL, request)),
  summary: async () =>
    parseWalletSummary(await ipcRenderer.invoke(WALLET.CHANNEL)),
});

contextBridge.exposeInMainWorld('desktopUpdate', {
  run: (action: unknown) => ipcRenderer.invoke(DESKTOP_UPDATE.CHANNEL, action),
});
