import { INSTALL_ACTION, PREVIEW_INSTALL } from './constants';

const { SOURCE, INSTALLED } = PREVIEW_INSTALL;

export type InstallSource = (typeof SOURCE)[keyof typeof SOURCE];
export type InstalledCopy = (typeof INSTALLED)[keyof typeof INSTALLED];
export type InstallAction =
  (typeof INSTALL_ACTION)[keyof typeof INSTALL_ACTION];
export type InstallPromptCopy = {
  title: string;
  description: string;
  confirm: string;
  toast: string;
};

const DOCK_NOTE =
  'If Gyblos is pinned to the Dock, drag the copy in Applications onto the Dock and remove the old pin.';

const MOVE_LEAD: Record<
  Exclude<InstallSource, typeof SOURCE.APPLICATIONS>,
  string
> = {
  [SOURCE.OTHER]:
    'Gyblos is running from outside Applications. Moving it to Applications keeps it in the standard place.',
  [SOURCE.DISK_IMAGE]:
    'Gyblos is running from its disk image. Moving it to Applications copies it there. If the move works, Gyblos reopens from Applications.',
  [SOURCE.TRANSLOCATED]:
    'macOS is running Gyblos from a temporary copy of a downloaded app. Moving it to Applications copies it there. If the move works, Gyblos reopens from Applications.',
};

export function installSource(appPath: string): InstallSource {
  if (appPath.startsWith('/Applications/')) return SOURCE.APPLICATIONS;
  if (appPath.includes('/AppTranslocation/')) return SOURCE.TRANSLOCATED;
  if (appPath.startsWith('/Volumes/')) return SOURCE.DISK_IMAGE;
  return SOURCE.OTHER;
}

export function parseInstallSource(value: string | null): InstallSource {
  return (
    Object.values(SOURCE).find((source) => source === value) ?? SOURCE.OTHER
  );
}

export function parseInstalledCopy(value: string | null): InstalledCopy {
  return (
    Object.values(INSTALLED).find((installed) => installed === value) ??
    INSTALLED.NONE
  );
}

export function applicationsPromptAction(
  source: InstallSource,
  installed: InstalledCopy,
): InstallAction {
  if (source === SOURCE.APPLICATIONS) return INSTALL_ACTION.NONE;
  if (installed === INSTALLED.RUNNING_OLDER)
    return INSTALL_ACTION.QUIT_OLDER_FIRST;
  if (installed === INSTALLED.CURRENT || installed === INSTALLED.RUNNING)
    return INSTALL_ACTION.OPEN_INSTALLED;
  return INSTALL_ACTION.MOVE;
}

export function applicationsPromptCopy(
  source: InstallSource,
  installed: InstalledCopy,
): InstallPromptCopy | null {
  if (source === SOURCE.APPLICATIONS) return null;
  if (
    applicationsPromptAction(source, installed) ===
    INSTALL_ACTION.QUIT_OLDER_FIRST
  )
    return {
      title: 'Quit the older Gyblos first',
      description:
        'The copy in Applications is an older version and it is running. Quit it, then open this copy again to move it to Applications.',
      confirm: 'Got it',
      toast: 'Preview only: nothing was quit or moved.',
    };
  if (
    applicationsPromptAction(source, installed) ===
    INSTALL_ACTION.OPEN_INSTALLED
  )
    return installed === INSTALLED.RUNNING
      ? {
          title: 'Gyblos is already open from Applications',
          description: `That copy is running. Switch to its window and close this copy. ${DOCK_NOTE}`,
          confirm: 'Open Applications copy',
          toast: 'Preview only: nothing was opened or closed.',
        }
      : {
          title: 'Gyblos is already in Applications',
          description: `The copy in Applications is the same version or newer. Open it and close this copy. ${DOCK_NOTE}`,
          confirm: 'Open Applications copy',
          toast: 'Preview only: nothing was opened or closed.',
        };
  const older =
    installed === INSTALLED.OLDER
      ? ' If the move works, the older copy in Applications goes to the Trash.'
      : '';
  return {
    title: 'Move Gyblos to Applications?',
    description: `${MOVE_LEAD[source]}${older} ${DOCK_NOTE}`,
    confirm: 'Move to Applications',
    toast: 'Preview only: nothing was moved.',
  };
}
