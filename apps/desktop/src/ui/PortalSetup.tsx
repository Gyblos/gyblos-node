import { useState } from 'react';

import {
  parseRemoteAccessToken,
  parseRemotePublicUrl,
  REMOTE_ACCESS,
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
} from '../remote-access-model';
import { BUTTON_VARIANT } from './constants';
import { FormActions } from './Form';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import type { RemoteController, RemoteSetupInput } from './portal-shared';
import { SHARING_COPY } from './portal-sharing-copy';
import { PortalSetupInput, PortalSetupSteps } from './PortalSetupGuide';
import { TONE } from './status-tone';
import { Button } from './UI';

function setupErrors(
  update: boolean,
  urlValue: string,
  tokenValue: string,
  showUrl: boolean,
  showToken: boolean,
) {
  const parsedUrl = parseRemotePublicUrl(urlValue);
  const parsedToken = parseRemoteAccessToken(tokenValue);
  return {
    parsedUrl,
    parsedToken,
    urlError: !showUrl
      ? undefined
      : !urlValue
        ? update
          ? undefined
          : 'Enter the public HTTPS origin.'
        : parsedUrl
          ? undefined
          : 'Use a bare HTTPS origin, without a path or trailing slash.',
    tokenError: !showToken
      ? undefined
      : !tokenValue
        ? update
          ? undefined
          : 'Paste the connector token.'
        : parsedToken
          ? undefined
          : 'Paste only the connector token, without spaces or extra text.',
  };
}
function usePortalSetup(
  remote: RemoteController,
  update: boolean,
  close: (() => void) | undefined,
) {
  const [publicUrl, setPublicUrl] = useState('');
  const [token, setToken] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [urlTouched, setUrlTouched] = useState(false);
  const [tokenTouched, setTokenTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const errors = setupErrors(
    update,
    publicUrl,
    token,
    attempted || urlTouched,
    attempted || tokenTouched,
  );
  const urlValid = update && !publicUrl ? true : !!errors.parsedUrl;
  const tokenValid = update && !token ? true : !!errors.parsedToken;
  const changed = !update || !!publicUrl || !!token;
  const state = remote.status?.state;
  const startAction =
    state === REMOTE_ACCESS_STATE.ERROR
      ? REMOTE_ACCESS_ACTION.RETRY
      : REMOTE_ACCESS_ACTION.ENABLE;
  const finish = () => {
    const input: RemoteSetupInput = {};
    if (publicUrl) input.publicUrl = publicUrl;
    if (token) input.token = token;
    setConfirming(false);
    setToken('');
    close?.();
    void remote.run(startAction, input);
  };
  return {
    attempted,
    confirming,
    errors,
    finish,
    publicUrl,
    setAttempted,
    setConfirming,
    setPublicUrl,
    setToken,
    setTokenTouched,
    setUrlTouched,
    token,
    valid: urlValid && tokenValid && changed,
  };
}
type PortalSetupModel = ReturnType<typeof usePortalSetup>;
function PortalSetupIntro({ update }: { update: boolean }) {
  return (
    <div className="portal-setup-copy">
      <strong>
        {update ? 'Update the saved tunnel pair' : 'Connect the tunnel'}
      </strong>
      <p className="ui-help-text">
        {update
          ? 'Leave a field empty to keep its saved value. The replacement pair is written together when sharing starts.'
          : 'Enter both values once. After that, the switch uses the saved pair with no further input.'}
      </p>
    </div>
  );
}
function PortalSetupActions({
  update,
  busy,
  close,
}: {
  update: boolean;
  busy: boolean;
  close?(): void;
}) {
  return (
    <FormActions align="start">
      {close && <Button onClick={close}>Cancel</Button>}
      <Button variant={BUTTON_VARIANT.PRIMARY} disabled={busy} type="submit">
        {update ? 'Review update' : 'Review sharing'}
      </Button>
    </FormActions>
  );
}
function PortalSetupForm({
  remote,
  update,
  close,
  setup,
}: {
  remote: RemoteController;
  update: boolean;
  close?(): void;
  setup: PortalSetupModel;
}) {
  return (
    <form
      className="ui-form portal-setup-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setup.setAttempted(true);
        if (setup.valid) setup.setConfirming(true);
      }}
    >
      <PortalSetupIntro update={update} />
      <PortalSetupInput
        id={update ? 'portal-update-url' : 'portal-setup-url'}
        label="Public URL"
        value={setup.publicUrl}
        placeholder={update ? 'https://' : 'https://portal.example.com'}
        help="The bare HTTPS origin you published — no path or trailing slash."
        error={setup.errors.urlError}
        disabled={remote.busy}
        onChange={setup.setPublicUrl}
        onBlur={() => setup.setUrlTouched(true)}
      />
      {update && setup.attempted && !setup.publicUrl && !setup.token && (
        <Notice tone={TONE.DANGER}>
          Enter a replacement public URL or connector token, or cancel.
        </Notice>
      )}
      <PortalSetupInput
        id={update ? 'portal-update-token' : 'portal-setup-token'}
        label="Cloudflare connector token"
        type="password"
        value={setup.token}
        help={
          update
            ? 'Paste a replacement token, or leave empty to keep the saved token.'
            : 'Paste only the token from the Cloudflare dashboard. It is never shown again.'
        }
        error={setup.errors.tokenError}
        disabled={remote.busy}
        maxLength={REMOTE_ACCESS.MAX_TOKEN}
        onChange={setup.setToken}
        onBlur={() => setup.setTokenTouched(true)}
      />
      <PortalSetupActions update={update} busy={remote.busy} close={close} />
    </form>
  );
}
function PortalSetupConfirmation({
  remote,
  update,
  setup,
}: {
  remote: RemoteController;
  update: boolean;
  setup: PortalSetupModel;
}) {
  return (
    <Modal
      title={update ? 'Update setup and share?' : 'Save setup and share?'}
      size="sm"
      close={() => setup.setConfirming(false)}
    >
      <p>
        {SHARING_COPY.exposure} {SHARING_COPY.provider}
      </p>
      <FormActions>
        <Button onClick={() => setup.setConfirming(false)}>Back</Button>
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={remote.busy}
          onClick={setup.finish}
        >
          {update ? 'Update and start sharing' : 'Save and start sharing'}
        </Button>
      </FormActions>
    </Modal>
  );
}
export function PortalSetupPanel({
  remote,
  update = false,
  close,
}: {
  remote: RemoteController;
  update?: boolean;
  close?(): void;
}) {
  const setup = usePortalSetup(remote, update, close);
  const form = (
    <PortalSetupForm
      remote={remote}
      update={update}
      close={close}
      setup={setup}
    />
  );
  return (
    <div className="portal-setup" data-update={update || undefined}>
      {update ? (
        form
      ) : (
        <div className="portal-setup-grid">
          <PortalSetupSteps />
          {form}
        </div>
      )}
      <MotionPresence>
        {setup.confirming && (
          <PortalSetupConfirmation
            remote={remote}
            update={update}
            setup={setup}
          />
        )}
      </MotionPresence>
    </div>
  );
}
export function TunnelSetupSummary({
  remote,
  onUpdate,
}: {
  remote: RemoteController;
  onUpdate: () => void;
}) {
  const state = remote.status?.state;
  const live =
    state === REMOTE_ACCESS_STATE.STARTING ||
    state === REMOTE_ACCESS_STATE.ONLINE;
  return (
    <>
      <div className="portal-setup-summary">
        <div>
          <strong>Cloudflare tunnel</strong>
          <small>
            The token and public URL are saved together on this computer. The
            token is never shown.
          </small>
        </div>
        <Button disabled={remote.busy || live} onClick={onUpdate}>
          Update setup
        </Button>
      </div>
      {live && (
        <p className="ui-help-text portal-setup-note">
          Stop sharing before replacing the tunnel token or URL.
        </p>
      )}
    </>
  );
}
