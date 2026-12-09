import { useEffect, useState } from 'react';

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
    };
  }
}

export function InstallLocationPrompt() {
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [open, setOpen] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    const bridge = window.desktopInstall;
    if (!bridge) return;
    void bridge.prompt().then(setPrompt, () => setPrompt(null));
  }, []);
  if (!prompt || !open) return null;
  const confirm = async () => {
    const done = await window.desktopInstall
      ?.run(prompt.action)
      .catch(() => false);
    if (done) setOpen(false);
    else setFailure(installFailureCopy(prompt.action));
  };
  return (
    <Modal
      title={prompt.title}
      description={prompt.description}
      size="sm"
      close={() => setOpen(false)}
    >
      {failure && (
        <p className="ui-help-text" role="alert">
          {failure}
        </p>
      )}
      <FormActions>
        <Button onClick={() => setOpen(false)}>Not now</Button>
        <Button variant={BUTTON_VARIANT.PRIMARY} onClick={() => void confirm()}>
          {prompt.confirm}
        </Button>
      </FormActions>
    </Modal>
  );
}
