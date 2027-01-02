// Exposes fixed probe, public wallet status/copy and bounded setup/backup interactions; no signing or raw IPC.
import { contextBridge, ipcRenderer } from 'electron';

import {
  parseLoginState,
  type LoginAction,
  type LoginState,
} from '@gyblos/config/desktop-login';
import { parseNetworkCatalog } from '@gyblos/node/catalog-model';

import { NETWORK_CATALOG_IPC } from './catalog/constants';
import {
  DESKTOP_CHANNELS,
  parseDesktopChannelClose,
  parseDesktopChannels,
} from './channels-model';
import {
  parseChatArchiveLoad,
  parseChatArchiveStatus,
} from './chat-archive-model';
import {
  CHAT_STORAGE,
  DESKTOP,
  DESKTOP_LOGIN,
  DESKTOP_UPDATE,
  DESKTOP_VERSION,
  INSTALL_LOCATION,
  SECRET_CLIPBOARD,
  STARTUP_PROGRESS,
} from './constants';
import { FUNDING, parseBuyerFunding } from './funding/model';
import { parseInstallPrompt } from './install-location';
import { DESKTOP_LINKS } from './links/model';
import { parseDesktopNetwork } from './network-model';
import { DESKTOP_NETWORK } from './network/model';
import { LOCAL_NODE, parseLocalNodeState } from './node-status';
import { parseProbeResult } from './probe-model';
import {
  DESKTOP_PROMO,
  parsePromoOutcome,
  parsePromoRequest,
  parsePromoState,
  PROMO_REASON,
} from './promo-model';
import { parseRecoveryChannels } from './recovery-model';
import { DESKTOP_RECOVERY } from './recovery/constants';
import { parseStartupProgress } from './startup-progress';
import { ONBOARDING } from './ui/constants';
import { onboardingMarker } from './ui/onboarding-state';
import type { DesktopUpdateAction } from './update-install';
import { parseUsdcApiState, USDC_API } from './usdc-api-model';
import { parseDesktopVersion } from './version-model';
import {
  BACKUP_FLOW,
  parseBackupLocation,
  parseBackupResult,
} from './wallet/backup-flow-model';
import { parseWalletSummary, WALLET } from './wallet/model';
import { parseWalletPrivateKeyReply } from './wallet/private-key';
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
  version: async () =>
    parseDesktopVersion(await ipcRenderer.invoke(DESKTOP_VERSION.CHANNEL)),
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
});
contextBridge.exposeInMainWorld('desktopSecrets', {
  releaseClipboard: async () => {
    await ipcRenderer.invoke(SECRET_CLIPBOARD.RELEASE_CHANNEL);
  },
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
  prepareChannel: async (offerId: string) =>
    (await ipcRenderer.invoke(FUNDING.prepare, offerId)) === true,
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
contextBridge.exposeInMainWorld('desktopOnboarding', {
  marker: async () =>
    onboardingMarker(await ipcRenderer.invoke(ONBOARDING.READ_CHANNEL)),
  save: async (marker: unknown) =>
    (await ipcRenderer.invoke(ONBOARDING.WRITE_CHANNEL, marker)) === true,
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
contextBridge.exposeInMainWorld('desktopLinks', {
  open: async (kind: unknown, value?: unknown) =>
    (await ipcRenderer.invoke(DESKTOP_LINKS.OPEN_CHANNEL, kind, value)) ===
    true,
  reportBug: async () =>
    (await ipcRenderer.invoke(DESKTOP_LINKS.REPORT_BUG_CHANNEL)) === true,
});
contextBridge.exposeInMainWorld('desktopChannels', {
  list: async (read: unknown) =>
    parseDesktopChannels(
      await ipcRenderer.invoke(DESKTOP_CHANNELS.LIST_CHANNEL, read),
    ),
  close: async (nodeId: unknown) =>
    parseDesktopChannelClose(
      await ipcRenderer.invoke(DESKTOP_CHANNELS.CLOSE_CHANNEL, nodeId),
    ),
  retry: async (nodeId: unknown) =>
    (await ipcRenderer.invoke(DESKTOP_CHANNELS.RETRY_CHANNEL, nodeId)) === true,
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
  onPayer: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on(DESKTOP_X402.PAYER_CHANNEL, receive);
    return () =>
      ipcRenderer.removeListener(DESKTOP_X402.PAYER_CHANNEL, receive);
  },
});

contextBridge.exposeInMainWorld('desktopCatalog', {
  summary: async () =>
    parseNetworkCatalog(
      await ipcRenderer.invoke(NETWORK_CATALOG_IPC.STATUS_CHANNEL),
    ),
  lookupAuto: async (model: unknown) =>
    parseNetworkCatalog(
      await ipcRenderer.invoke(NETWORK_CATALOG_IPC.AUTO_LOOKUP_CHANNEL, model),
    ),
  lookup: async (model: unknown) =>
    parseNetworkCatalog(
      await ipcRenderer.invoke(NETWORK_CATALOG_IPC.LOOKUP_CHANNEL, model),
    ),
});

contextBridge.exposeInMainWorld('desktopNode', {
  summary: async () =>
    parseLocalNodeState(await ipcRenderer.invoke(LOCAL_NODE.STATUS_CHANNEL)),
  retry: async () =>
    parseLocalNodeState(await ipcRenderer.invoke(LOCAL_NODE.RETRY_CHANNEL)),
});

contextBridge.exposeInMainWorld('desktopPromo', {
  status: async () =>
    parsePromoState(await ipcRenderer.invoke(DESKTOP_PROMO.STATUS_CHANNEL)),
  set: async (request: unknown) => {
    const parsed = parsePromoRequest(request);
    if (!parsed) return { ok: false, reason: PROMO_REASON.REJECTED };
    return parsePromoOutcome(
      await ipcRenderer.invoke(DESKTOP_PROMO.SET_CHANNEL, parsed),
    );
  },
});
contextBridge.exposeInMainWorld('desktopProbe', {
  run: async () => parseProbeResult(await ipcRenderer.invoke(DESKTOP.CHANNEL)),
});
contextBridge.exposeInMainWorld('desktopWallet', {
  presence: async () => {
    const value: unknown = await ipcRenderer.invoke(
      WALLET_SETTINGS.PRESENCE_CHANNEL,
    );
    return typeof value === 'boolean' ? value : null;
  },
  unlock: async () =>
    parseWalletCollection(
      await ipcRenderer.invoke(WALLET_SETTINGS.UNLOCK_CHANNEL),
    ),
  chooseRecovery: async () => {
    const value: unknown = await ipcRenderer.invoke(
      WALLET_SETTINGS.CHOOSE_CHANNEL,
    );
    return typeof value === 'string' || value === null ? value : false;
  },
  discardRecovery: async () => {
    await ipcRenderer.invoke(WALLET_SETTINGS.DISCARD_CHANNEL);
  },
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
  backupLocation: async (action: unknown) =>
    parseBackupLocation(
      await ipcRenderer.invoke(BACKUP_FLOW.LOCATION_CHANNEL, action),
    ),
  privateKey: async () =>
    parseWalletPrivateKeyReply(
      await ipcRenderer.invoke(WALLET.PRIVATE_KEY_CHANNEL),
    ),
  copyPrivateKey: async (key: unknown) =>
    typeof key === 'string' &&
    (await ipcRenderer.invoke(WALLET.COPY_PRIVATE_KEY_CHANNEL, key)) === true,
  openGuide: async () =>
    (await ipcRenderer.invoke(WALLET.GUIDE_CHANNEL)) === true,
  summary: async () =>
    parseWalletSummary(await ipcRenderer.invoke(WALLET.CHANNEL)),
  onChanged: (listener: () => void) => {
    const receive = () => listener();
    ipcRenderer.on(WALLET_SETTINGS.CHANGED_CHANNEL, receive);
    return () =>
      ipcRenderer.removeListener(WALLET_SETTINGS.CHANGED_CHANNEL, receive);
  },
});

contextBridge.exposeInMainWorld('desktopUpdate', {
  run: (action: DesktopUpdateAction) =>
    ipcRenderer.invoke(DESKTOP_UPDATE.CHANNEL, action),
});
contextBridge.exposeInMainWorld('desktopInstall', {
  prompt: async () =>
    parseInstallPrompt(
      await ipcRenderer.invoke(INSTALL_LOCATION.PROMPT_CHANNEL),
    ),
  run: async (action: unknown) =>
    (await ipcRenderer.invoke(INSTALL_LOCATION.RUN_CHANNEL, action)) === true,
  dismiss: async () => {
    await ipcRenderer.invoke(INSTALL_LOCATION.DISMISS_CHANNEL);
  },
});

contextBridge.exposeInMainWorld('desktopLogin', {
  retryWorkspace: () => ipcRenderer.send(DESKTOP_LOGIN.RETRY_WORKSPACE),
  copyCode: async () => (await ipcRenderer.invoke(DESKTOP_LOGIN.COPY)) === true,
  openGitHub: async () =>
    (await ipcRenderer.invoke(DESKTOP_LOGIN.OPEN)) === true,
  read: async () =>
    parseLoginState(await ipcRenderer.invoke(DESKTOP_LOGIN.READ)),
  send: (action: LoginAction) => ipcRenderer.send(DESKTOP_LOGIN.ACTION, action),
  subscribe: (listener: (state: LoginState) => void) => {
    const changed = (_: unknown, input: unknown) =>
      listener(parseLoginState(input));
    ipcRenderer.on(DESKTOP_LOGIN.STATE, changed);
    return () => {
      ipcRenderer.off(DESKTOP_LOGIN.STATE, changed);
    };
  },
});
