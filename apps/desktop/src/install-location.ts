import { controlObject } from '@gyblos/protocol/control-validation';

import { INSTALL_LOCATION } from './constants';

const { SOURCE, INSTALLED, ACTION, DIAGNOSTICS } = INSTALL_LOCATION;

export type InstallSource = (typeof SOURCE)[keyof typeof SOURCE];
export type InstalledCopy = (typeof INSTALLED)[keyof typeof INSTALLED];
export type InstallAction = (typeof ACTION)[keyof typeof ACTION];
export type InstallPrompt = {
  title: string;
  description: string;
  confirm: string;
  action: InstallAction;
};
export type ApplicationsCopy = {
  bundleId: string | null;
  version: string | null;
  running: boolean;
};
export type OwnIdentity = { bundleId: string; version: string };
export type InstallDiagnosticPhase =
  (typeof DIAGNOSTICS.PHASE)[keyof typeof DIAGNOSTICS.PHASE];
export type InstallDiagnosticCode =
  (typeof DIAGNOSTICS.CODE)[keyof typeof DIAGNOSTICS.CODE];
export type InstallReport = (
  phase: InstallDiagnosticPhase,
  code: InstallDiagnosticCode,
) => void;
export type InstallLocationDeps = {
  bundlePath(): string | null;
  applicationsCopy(): Promise<ApplicationsCopy | null>;
  ownIdentity(): Promise<OwnIdentity>;
  moveToApplications(
    conflictHandler: (conflictType: 'exists' | 'existsAndRunning') => boolean,
  ): boolean;
  openApplications(): Promise<boolean>;
  report: InstallReport;
};

export const INSTALL_LOCATION_COPY = {
  DOCK_NOTE:
    'If Gyblos is pinned to the Dock, drag the copy in Applications onto the Dock and remove the old pin.',
  MOVE_FAILED:
    'Gyblos could not move itself to Applications. Drag Gyblos to Applications in Finder, then open it from there.',
  OPEN_FAILED:
    'Gyblos could not open the copy in Applications. Open it from Finder.',
} as const;

export function installFailureCopy(action: InstallAction): string {
  return action === ACTION.OPEN_INSTALLED
    ? INSTALL_LOCATION_COPY.OPEN_FAILED
    : INSTALL_LOCATION_COPY.MOVE_FAILED;
}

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

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;
const NUMERIC = /^\d+$/;
const CORE_PARTS = 3;

export function installSource(bundlePath: string): InstallSource {
  if (bundlePath.startsWith('/Applications/')) return SOURCE.APPLICATIONS;
  if (bundlePath.includes('/AppTranslocation/')) return SOURCE.TRANSLOCATED;
  if (bundlePath.startsWith('/Volumes/')) return SOURCE.DISK_IMAGE;
  return SOURCE.OTHER;
}

export function compareVersions(left: string, right: string): number | null {
  const leftMatch = VERSION.exec(left);
  const rightMatch = VERSION.exec(right);
  if (!leftMatch || !rightMatch) return null;
  for (let part = 1; part <= CORE_PARTS; part++) {
    const diff = Number(leftMatch[part]) - Number(rightMatch[part]);
    if (diff !== 0) return Math.sign(diff);
  }
  const [leftPrerelease, rightPrerelease] = [leftMatch[4], rightMatch[4]];
  if (leftPrerelease === undefined && rightPrerelease === undefined) return 0;
  if (leftPrerelease === undefined) return 1;
  if (rightPrerelease === undefined) return -1;
  return comparePrerelease(leftPrerelease, rightPrerelease);
}

function comparePrerelease(left: string, right: string): number {
  const leftParts = left.split('.');
  const rightParts = right.split('.');
  const count = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < count; index++) {
    const leftPart = leftParts[index];
    const rightPart = rightParts[index];
    if (leftPart === undefined) return -1;
    if (rightPart === undefined) return 1;
    const leftNumeric = NUMERIC.test(leftPart);
    const rightNumeric = NUMERIC.test(rightPart);
    if (leftNumeric && rightNumeric) {
      const diff = Number(leftPart) - Number(rightPart);
      if (diff !== 0) return Math.sign(diff);
    } else if (leftNumeric !== rightNumeric) {
      return leftNumeric ? -1 : 1;
    } else if (leftPart !== rightPart) {
      return leftPart < rightPart ? -1 : 1;
    }
  }
  return 0;
}

export function installedCopyState(
  copy: ApplicationsCopy | null,
  own: OwnIdentity,
): InstalledCopy | null {
  if (copy === null) return INSTALLED.NONE;
  if (copy.bundleId !== own.bundleId || copy.version === null) return null;
  const order = compareVersions(copy.version, own.version);
  if (order === null) return null;
  if (order < 0)
    return copy.running ? INSTALLED.RUNNING_OLDER : INSTALLED.OLDER;
  return copy.running ? INSTALLED.RUNNING : INSTALLED.CURRENT;
}

export function applicationsPromptAction(
  source: InstallSource,
  installed: InstalledCopy,
): InstallAction {
  if (source === SOURCE.APPLICATIONS) return ACTION.NONE;
  if (installed === INSTALLED.RUNNING_OLDER) return ACTION.QUIT_OLDER_FIRST;
  if (installed === INSTALLED.CURRENT || installed === INSTALLED.RUNNING)
    return ACTION.OPEN_INSTALLED;
  return ACTION.MOVE;
}

export function applicationsPromptCopy(
  source: InstallSource,
  installed: InstalledCopy,
): Omit<InstallPrompt, 'action'> | null {
  if (source === SOURCE.APPLICATIONS) return null;
  const action = applicationsPromptAction(source, installed);
  if (action === ACTION.QUIT_OLDER_FIRST)
    return {
      title: 'Quit the older Gyblos first',
      description:
        'The copy in Applications is an older version and it is running. Quit it, then open this copy again to move it to Applications.',
      confirm: 'Got it',
    };
  if (action === ACTION.OPEN_INSTALLED)
    return installed === INSTALLED.RUNNING
      ? {
          title: 'Gyblos is already open from Applications',
          description: `That copy is running. Switch to its window and close this copy. ${INSTALL_LOCATION_COPY.DOCK_NOTE}`,
          confirm: 'Open Applications copy',
        }
      : {
          title: 'Gyblos is already in Applications',
          description: `The copy in Applications is the same version or newer. Open it and close this copy. ${INSTALL_LOCATION_COPY.DOCK_NOTE}`,
          confirm: 'Open Applications copy',
        };
  const older =
    installed === INSTALLED.OLDER
      ? ' If the move works, the older copy in Applications goes to the Trash.'
      : '';
  return {
    title: 'Move Gyblos to Applications?',
    description: `${MOVE_LEAD[source]}${older} ${INSTALL_LOCATION_COPY.DOCK_NOTE}`,
    confirm: 'Move to Applications',
  };
}

export function parseInstallRun(value: unknown): InstallAction | null {
  return Object.values(ACTION).find((action) => action === value) ?? null;
}

export function parseInstallPrompt(value: unknown): InstallPrompt | null {
  try {
    const row = controlObject(value, [
      'title',
      'description',
      'confirm',
      'action',
    ]);
    const action = parseInstallRun(row.action);
    if (
      typeof row.title !== 'string' ||
      typeof row.description !== 'string' ||
      typeof row.confirm !== 'string' ||
      action === null
    )
      return null;
    return {
      title: row.title,
      description: row.description,
      confirm: row.confirm,
      action,
    };
  } catch {
    return null;
  }
}

export async function installLocationPrompt(
  deps: InstallLocationDeps,
): Promise<InstallPrompt | null> {
  const bundle = deps.bundlePath();
  if (bundle === null || !bundle.endsWith(`/${INSTALL_LOCATION.BUNDLE_NAME}`))
    return null;
  const source = installSource(bundle);
  if (source === SOURCE.APPLICATIONS) return null;
  const installed = installedCopyState(
    await deps.applicationsCopy(),
    await deps.ownIdentity(),
  );
  if (installed === null) return null;
  const copy = applicationsPromptCopy(source, installed);
  if (copy === null) return null;
  return { ...copy, action: applicationsPromptAction(source, installed) };
}

export function installPromptSession(deps: InstallLocationDeps) {
  let dismissed = false;
  return {
    prompt: async (): Promise<InstallPrompt | null> =>
      dismissed ? null : installLocationPrompt(deps),
    dismiss() {
      dismissed = true;
    },
  };
}

export async function runInstallLocation(
  deps: InstallLocationDeps,
  requested: InstallAction,
): Promise<boolean> {
  const current = (await installLocationPrompt(deps))?.action ?? ACTION.NONE;
  if (requested !== current) return false;
  try {
    const done = await attemptInstall(deps, current);
    if (!done) reportFailure(deps, current);
    return done;
  } catch {
    reportFailure(deps, current);
    return false;
  }
}

async function attemptInstall(
  deps: InstallLocationDeps,
  current: InstallAction,
): Promise<boolean> {
  if (current === ACTION.MOVE)
    return deps.moveToApplications((conflictType) => conflictType === 'exists');
  if (current === ACTION.OPEN_INSTALLED) return deps.openApplications();
  return true;
}

function reportFailure(
  deps: InstallLocationDeps,
  current: InstallAction,
): void {
  if (current === ACTION.MOVE)
    deps.report(DIAGNOSTICS.PHASE.MOVE, DIAGNOSTICS.CODE.MOVE_FAILED);
  else if (current === ACTION.OPEN_INSTALLED)
    deps.report(DIAGNOSTICS.PHASE.OPEN, DIAGNOSTICS.CODE.OPEN_FAILED);
}

export function runsApplicationsCopy(
  processes: string,
  executable: string,
): boolean {
  const path = `${INSTALL_LOCATION.APPLICATIONS_BUNDLE}/Contents/MacOS/${executable}`;
  return processes.split('\n').some((line) => line.trim() === path);
}
