// Displays host-validated update metadata; only the host opens the fixed release page.
import { ArrowCircleUp } from '@phosphor-icons/react';
import { useCallback, useEffect, useState } from 'react';

import { DESKTOP_UPDATE } from '../constants';
import type { DesktopUpdateFailure } from '../update-check';
import type {
  DesktopUpdateAction,
  DesktopUpdateStatus,
} from '../update-install';
import { observeDesktopUpdates } from '../update-session';
import { BUTTON_VARIANT } from './constants';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Button } from './UI';

declare global {
  interface Window {
    desktopUpdate?: {
      run(action: DesktopUpdateAction): Promise<DesktopUpdateStatus>;
    };
  }
}
const FAILURE_COPY: Record<DesktopUpdateFailure, string> = {
  [DESKTOP_UPDATE.FAILURE.DOWNLOAD]:
    'The download did not finish. Check the connection and try again.',
  [DESKTOP_UPDATE.FAILURE.VERIFY]:
    'The new version did not pass the checks, so it was not installed.',
  [DESKTOP_UPDATE.FAILURE.NOT_IN_APPLICATIONS]:
    'Move Gyblos to Applications, then try again.',
  [DESKTOP_UPDATE.FAILURE.NOT_WRITABLE]:
    'Gyblos cannot replace itself in Applications on this account. Quit Gyblos, then drag the new version from the release disk image into Applications.',
};
export function useDesktopUpdate() {
  const [update, setUpdate] = useState<DesktopUpdateStatus | null>(null);
  const phase = update?.phase;
  useEffect(() => {
    const bridge = window.desktopUpdate;
    if (!bridge) return;
    return observeDesktopUpdates(
      () => bridge.run(DESKTOP_UPDATE.STATUS),
      setUpdate,
    );
  }, []);
  useEffect(() => {
    if (phase !== DESKTOP_UPDATE.PHASE.DOWNLOADING) return;
    const timer = setInterval(() => {
      void window.desktopUpdate
        ?.run(DESKTOP_UPDATE.STATUS)
        .then(setUpdate, () => {});
    }, DESKTOP_UPDATE.PROGRESS_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [phase]);
  const act = useCallback(async (action: DesktopUpdateAction) => {
    const bridge = window.desktopUpdate;
    if (!bridge) return;
    try {
      setUpdate(await bridge.run(action));
    } catch {
      if (action === DESKTOP_UPDATE.INSTALL)
        setUpdate(
          (prev) =>
            prev && {
              ...prev,
              phase: DESKTOP_UPDATE.PHASE.FAILED,
              failure: DESKTOP_UPDATE.FAILURE.DOWNLOAD,
            },
        );
    }
  }, []);
  return { update, act };
}
function footerLabel(update: DesktopUpdateStatus) {
  switch (update.phase) {
    case DESKTOP_UPDATE.PHASE.DOWNLOADING:
      return 'Downloading ' + update.percent + '%';
    case DESKTOP_UPDATE.PHASE.READY:
      return 'Update ready';
    case DESKTOP_UPDATE.PHASE.FAILED:
      return 'Update failed';
    default:
      return 'Update to ' + update.available;
  }
}
function UpdateDialog({
  update,
  act,
  close,
}: {
  update: DesktopUpdateStatus;
  act(action: DesktopUpdateAction): Promise<void>;
  close(): void;
}) {
  const { phase, percent, failure } = update;
  const description =
    phase === DESKTOP_UPDATE.PHASE.READY
      ? 'The update is ready to install.'
      : phase === DESKTOP_UPDATE.PHASE.FAILED
        ? 'The update was not installed.'
        : 'Downloading the new version.';
  return (
    <Modal
      title={'Gyblos ' + update.available}
      description={description}
      size="sm"
      close={close}
    >
      {phase === DESKTOP_UPDATE.PHASE.READY ? (
        <>
          <p className="ui-help-text">
            Restart the app to finish. Your chats, API keys and wallet stay on
            this computer.
          </p>
          <FormActions>
            <Button
              variant={BUTTON_VARIANT.PRIMARY}
              onClick={() => void act(DESKTOP_UPDATE.RESTART)}
            >
              Restart app
            </Button>
          </FormActions>
        </>
      ) : phase === DESKTOP_UPDATE.PHASE.FAILED ? (
        <>
          <p role="alert">Could not update. Nothing was changed.</p>
          {failure && <p className="ui-help-text">{FAILURE_COPY[failure]}</p>}
          <FormActions>
            <Button
              variant={BUTTON_VARIANT.PRIMARY}
              onClick={() => void act(DESKTOP_UPDATE.INSTALL)}
            >
              Try again
            </Button>
          </FormActions>
        </>
      ) : (
        <>
          <progress
            className="pk-progress"
            aria-label="Download progress"
            max={DESKTOP_UPDATE.PROGRESS.SCALE}
            value={percent}
          />
          <p className="ui-help-text">
            {percent}% downloaded. Gyblos keeps running.
          </p>
        </>
      )}
    </Modal>
  );
}
export function UpdateNotice({
  update,
  act,
  open,
  setOpen,
}: {
  update: DesktopUpdateStatus | null;
  act(action: DesktopUpdateAction): Promise<void>;
  open: boolean;
  setOpen(value: boolean): void;
}) {
  const installable = Boolean(update?.installable);
  const phase = update?.phase;
  useEffect(() => {
    if (open && update?.available && !installable) {
      setOpen(false);
      void act(DESKTOP_UPDATE.OPEN);
    } else if (open && installable && phase === DESKTOP_UPDATE.PHASE.IDLE) {
      void act(DESKTOP_UPDATE.INSTALL);
    }
  }, [open, update?.available, installable, phase, act, setOpen]);
  if (!update?.available) return null;
  if (!installable)
    return (
      <Button
        className="pk-update"
        onClick={() => void act(DESKTOP_UPDATE.OPEN)}
      >
        <ArrowCircleUp size={14} weight="fill" aria-hidden="true" />
        Update to {update.available}
      </Button>
    );
  return (
    <>
      <Button
        className="pk-update"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <ArrowCircleUp size={14} weight="fill" aria-hidden="true" />
        {footerLabel(update)}
      </Button>
      <MotionPresence>
        {open && (
          <UpdateDialog
            update={update}
            act={act}
            close={() => setOpen(false)}
          />
        )}
      </MotionPresence>
    </>
  );
}
