import { basename, dirname, join, resolve } from 'node:path';

import { BACKUP_FLOW, type BackupLocation } from './backup-flow-model';

export function backupFolderLabel(directory: string, home: string) {
  const folder = resolve(directory);
  if (folder === resolve(home)) return BACKUP_FLOW.HOME_LABEL;
  return basename(folder) || BACKUP_FLOW.ROOT_LABEL;
}
export function createBackupLocation(
  documents: string,
  home: string,
  pick: (defaultPath: string) => Promise<string | null>,
) {
  let target = join(documents, BACKUP_FLOW.FILENAME);
  let saved: string | null = null;
  function view(): BackupLocation {
    return {
      folder: backupFolderLabel(dirname(target), home),
      saved:
        saved &&
        `${backupFolderLabel(dirname(saved), home)}/${basename(saved)}`,
    };
  }
  return {
    view,
    target: () => target,
    saved(path: string) {
      saved = path;
    },
    async change() {
      const path = await pick(target);
      if (path) target = path;
      return view();
    },
  };
}
