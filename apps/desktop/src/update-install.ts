import { DESKTOP_UPDATE } from './constants';
import {
  DesktopUpdateError,
  type DesktopArchive,
  type DesktopUpdate,
  type DesktopUpdateFailure,
} from './update-check';

type Phase = (typeof DESKTOP_UPDATE.PHASE)[keyof typeof DESKTOP_UPDATE.PHASE];

export type DesktopUpdateAction =
  | typeof DESKTOP_UPDATE.STATUS
  | typeof DESKTOP_UPDATE.INSTALL
  | typeof DESKTOP_UPDATE.RESTART
  | typeof DESKTOP_UPDATE.OPEN;

interface DesktopInstallView {
  phase: Phase;
  percent: number;
  failure: DesktopUpdateFailure | null;
}

export type DesktopUpdateStatus = Pick<
  DesktopUpdate,
  'current' | 'available' | 'installable'
> &
  DesktopInstallView;

export interface DesktopInstallDeps {
  inApplications(): boolean;
  writable(): boolean;
  stage(): Promise<string>;
  download(
    archive: DesktopArchive,
    version: string,
    progress: (percent: number) => void,
  ): Promise<string>;
  extract(zip: string, stage: string): Promise<string>;
  verify(bundle: string, version: string): Promise<void>;
  discard(stage: string): Promise<void>;
  apply(bundle: string, stage: string): void;
}

type Staged = { bundle: string; stage: string } | null;

export function createDesktopInstall(deps: DesktopInstallDeps) {
  let view: DesktopInstallView = {
    phase: DESKTOP_UPDATE.PHASE.IDLE,
    percent: 0,
    failure: null,
  };
  let held: string | null = null;
  let staged: Staged = null;
  let launched = false;
  const failed = (failure: DesktopUpdateFailure) => {
    view = { phase: DESKTOP_UPDATE.PHASE.FAILED, percent: 0, failure };
  };
  return {
    view: (): DesktopInstallView => ({ ...view }),
    status(update: DesktopUpdate): DesktopUpdateStatus {
      const holding =
        view.phase === DESKTOP_UPDATE.PHASE.DOWNLOADING ||
        view.phase === DESKTOP_UPDATE.PHASE.READY;
      return {
        current: update.current,
        available: holding ? held : update.available,
        installable: holding || update.installable,
        ...view,
      };
    },
    async start(update: {
      available: string;
      archive: DesktopArchive;
    }): Promise<void> {
      if (
        view.phase === DESKTOP_UPDATE.PHASE.DOWNLOADING ||
        view.phase === DESKTOP_UPDATE.PHASE.READY
      )
        return;
      if (!deps.inApplications())
        return failed(DESKTOP_UPDATE.FAILURE.NOT_IN_APPLICATIONS);
      if (!deps.writable()) return failed(DESKTOP_UPDATE.FAILURE.NOT_WRITABLE);
      held = update.available;
      view = {
        phase: DESKTOP_UPDATE.PHASE.DOWNLOADING,
        percent: 0,
        failure: null,
      };
      let stage: string | null = null;
      let step: DesktopUpdateFailure = DESKTOP_UPDATE.FAILURE.NOT_WRITABLE;
      try {
        stage = await deps.stage();
        step = DESKTOP_UPDATE.FAILURE.DOWNLOAD;
        const zip = await deps.download(
          update.archive,
          update.available,
          (percent) => {
            view = { ...view, percent };
          },
        );
        view = { ...view, percent: DESKTOP_UPDATE.PROGRESS.SCALE };
        step = DESKTOP_UPDATE.FAILURE.VERIFY;
        const bundle = await deps.extract(zip, stage);
        await deps.verify(bundle, update.available);
        staged = { bundle, stage };
        view = {
          phase: DESKTOP_UPDATE.PHASE.READY,
          percent: DESKTOP_UPDATE.PROGRESS.SCALE,
          failure: null,
        };
      } catch (error) {
        if (stage) await deps.discard(stage).catch(() => {});
        failed(error instanceof DesktopUpdateError ? error.reason : step);
      }
    },
    restart(): void {
      if (view.phase !== DESKTOP_UPDATE.PHASE.READY || !staged)
        throw new Error('Update is not ready');
      if (launched) return;
      launched = true;
      deps.apply(staged.bundle, staged.stage);
    },
  };
}
