import { useEffect, useRef, useState } from 'react';

import { installFailureCopy, type InstallPrompt } from '../install-location';
import { BUTTON_VARIANT } from './constants';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { Button } from './UI';

declare global {
  interface Window {
    desktopInstall?: {
      prompt(): Promise<InstallPrompt | null>;
      run(action: unknown): Promise<boolean>;
      dismiss(): Promise<void>;
    };
  }
}

export function InstallLocationPrompt() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [open, setOpen] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  useEffect(() => {
    const bridge = window.desktopInstall;
    if (!bridge) return;
    void bridge.prompt().then(setPrompt, () => setPrompt(null));
  }, []);
  const hide = () => {
    setOpen(false);
    void window.desktopInstall?.dismiss().catch(() => undefined);
  };
  if (!prompt || !open) return null;
  const confirm = async (current: InstallPrompt) => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    const done = await window.desktopInstall
      ?.run(current.action)
      .catch(() => false);
    if (done === true) hide();
    else {
      const latest = await window.desktopInstall
        ?.prompt()
        .catch(() => undefined);
      if (latest !== undefined && latest?.action !== current.action) {
        setPrompt(latest);
        setFailure(null);
      } else setFailure(installFailureCopy(current.action));
    }
    submitting.current = false;
    setPending(false);
  };
  return (
    <Modal
      title={prompt.title}
      description={prompt.description}
      size="sm"
      close={() => {
        if (!pending) hide();
      }}
    >
      {failure && (
        <p className="ui-help-text" role="alert">
          {failure}
        </p>
      )}
      <FormActions>
        <Button disabled={pending} onClick={hide}>
          Not now
        </Button>
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={pending}
          onClick={() => void confirm(prompt)}
        >
          {prompt.confirm}
        </Button>
      </FormActions>
    </Modal>
  );
}
