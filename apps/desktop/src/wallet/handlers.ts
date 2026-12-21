// Fixed wallet IPC handlers authenticate the current window/main frame and arity.
// Null sessions (smoke) and foreign callers cannot start custody operations.
import {
  BACKUP_RESULT,
  parseBackupLocationAction,
  type BackupLocation,
  type BackupLocationAction,
} from './backup-flow-model';
import { WALLET_STATUS, walletSummary } from './model';
import { privateKeyHandlers } from './private-key-handlers';
import type { createDesktopWalletSession } from './session';
import {
  unavailableCollection,
  WALLET_SETTINGS_RESULT,
} from './settings-model';

type WalletHandlerSession = Pick<
  ReturnType<typeof createDesktopWalletSession>,
  | 'hasStoredWallet'
  | 'chooseRecovery'
  | 'discardRecovery'
  | 'summary'
  | 'collection'
  | 'run'
  | 'backup'
  | 'copy'
  | 'activate'
  | 'privateKey'
>;
interface WalletSender {
  sender: unknown;
  senderFrame: unknown;
}
interface WalletWindow {
  contents: unknown;
  mainFrame(): unknown;
  destroyed(): boolean;
}
interface WalletHostActions {
  location(action: BackupLocationAction): Promise<BackupLocation>;
  guide(): Promise<void>;
  confirmPrivateKey(): Promise<boolean>;
}
function accessHandlers(
  session: WalletHandlerSession | null,
  accepts: (
    event: WalletSender,
    args: readonly unknown[],
    count: number,
  ) => boolean,
) {
  return {
    presence: (event: WalletSender, args: readonly unknown[]) =>
      accepts(event, args, 0) && session ? session.hasStoredWallet() : null,
    choose: async (event: WalletSender, args: readonly unknown[]) => {
      if (!accepts(event, args, 0) || !session) return false;
      const name = await session.chooseRecovery();
      if (accepts(event, args, 0)) return name;
      session.discardRecovery();
      return false;
    },
    discard: (event: WalletSender, args: readonly unknown[]) => {
      if (accepts(event, args, 0)) session?.discardRecovery();
    },
  };
}

export function createWalletHandlers(
  session: WalletHandlerSession | null,
  window: WalletWindow,
  writeText: (text: string, secret: boolean) => void,
  host: WalletHostActions,
) {
  function accepts(
    event: WalletSender,
    args: readonly unknown[],
    count: number,
  ) {
    return (
      session !== null &&
      !window.destroyed() &&
      event.sender === window.contents &&
      event.senderFrame === window.mainFrame() &&
      args.length === count
    );
  }
  const key = privateKeyHandlers(
    session,
    () => host.confirmPrivateKey(),
    (text) => writeText(text, true),
  );
  return {
    ...accessHandlers(session, accepts),
    activate: async (
      event: WalletSender,
      args: readonly unknown[],
      existingOnly = false,
    ) => {
      if (!accepts(event, args, 0) || !session) return unavailableCollection();
      const value = await session.activate(existingOnly);
      return accepts(event, args, 0) ? value : unavailableCollection();
    },
    summary: (event: WalletSender, args: readonly unknown[]) =>
      accepts(event, args, 0) && session
        ? session.summary()
        : Promise.resolve(walletSummary(WALLET_STATUS.UNAVAILABLE)),
    collection: (event: WalletSender, args: readonly unknown[]) =>
      accepts(event, args, 0) && session
        ? session.collection()
        : Promise.resolve(unavailableCollection()),
    manage: (event: WalletSender, args: readonly unknown[]) =>
      accepts(event, args, 1) && session
        ? session.run(args[0])
        : Promise.resolve(WALLET_SETTINGS_RESULT.FAILED),
    backup: (event: WalletSender, args: readonly unknown[]) =>
      accepts(event, args, 1) && session
        ? session.backup(args[0])
        : Promise.resolve(BACKUP_RESULT.FAILED),
    location: async (event: WalletSender, args: readonly unknown[]) => {
      const action = parseBackupLocationAction(args[0]);
      if (!accepts(event, args, 1) || !action) return null;
      const value = await host.location(action);
      return accepts(event, args, 1) ? value : null;
    },
    guide: async (event: WalletSender, args: readonly unknown[]) => {
      if (!accepts(event, args, 0)) return false;
      await host.guide().catch(() => {});
      return true;
    },
    privateKey: (event: WalletSender, args: readonly unknown[]) =>
      key.reveal((values, count) => accepts(event, values, count), args),
    copyPrivateKey: (event: WalletSender, args: readonly unknown[]) =>
      key.copy((values, count) => accepts(event, values, count), args),
    copy: (event: WalletSender, args: readonly unknown[]) =>
      accepts(event, args, 1) && session
        ? session.copy(args, (text) => writeText(text, false))
        : Promise.resolve(false),
  };
}
