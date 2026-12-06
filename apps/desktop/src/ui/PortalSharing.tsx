import { CloudArrowUp, Globe, Key, ShareNetwork } from '@phosphor-icons/react';
import { useState } from 'react';

import { PORTAL_GUIDE_URL } from '../constants';
import {
  parseRemoteAccessToken,
  parseRemotePublicUrl,
  REMOTE_ACCESS,
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
  type RemoteAccessState,
} from '../remote-access-model';
import { BUTTON_VARIANT } from './constants';
import { FormActions, FormField, FormInput } from './Form';
import { Facts, Pair, StatePanel } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import type { PortalKeysController } from './Portal';
import {
  RemoteUrlField,
  type RemoteController,
  type RemoteSetupInput,
} from './portal-shared';
import { TONE, type Tone } from './status-tone';
import { Button, InlineSpinner, PagePanel } from './UI';

const SHARING_COPY = {
  exposure:
    'The public address is reachable from the internet while sharing is on.',
  provider: 'Cloudflare can technically see this traffic, including API keys.',
} as const;
function PortalDocsLink() {
  return (
    <a
      href={PORTAL_GUIDE_URL}
      target="_blank"
      rel="noreferrer"
      onClick={(event) => {
        event.preventDefault();
        void window.desktopRemoteAccess?.run({
          action: REMOTE_ACCESS_ACTION.OPEN_GUIDE,
        });
      }}
    >
      Learn more in the portal guide
    </a>
  );
}
const REMOTE_TAG: Record<RemoteAccessState, { label: string; tone: Tone }> = {
  [REMOTE_ACCESS_STATE.OFF]: { label: 'Off', tone: TONE.NEUTRAL },
  [REMOTE_ACCESS_STATE.STARTING]: { label: 'Starting', tone: TONE.INFO },
  [REMOTE_ACCESS_STATE.ONLINE]: { label: 'Online', tone: TONE.SUCCESS },
  [REMOTE_ACCESS_STATE.ERROR]: { label: 'Stopped', tone: TONE.DANGER },
  [REMOTE_ACCESS_STATE.BINARY_MISSING]: {
    label: 'Unavailable',
    tone: TONE.WARNING,
  },
};
function SharingOnboarding() {
  return (
    <div className="portal-onboarding">
      <p>
        {SHARING_COPY.exposure} {SHARING_COPY.provider}
      </p>
      <p className="ui-help-text">
        <PortalDocsLink />
      </p>
    </div>
  );
}
function PortalSetupInput({
  id,
  label,
  value,
  type = 'text',
  placeholder,
  help,
  error,
  disabled,
  maxLength,
  onChange,
  onBlur,
}: {
  id: string;
  label: string;
  value: string;
  type?: 'text' | 'password';
  placeholder?: string;
  help: string;
  error?: string;
  disabled?: boolean;
  maxLength?: number;
  onChange(value: string): void;
  onBlur(): void;
}) {
  const noteId = id + '-note';
  return (
    <FormField htmlFor={id} label={label}>
      <FormInput
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        disabled={disabled}
        maxLength={maxLength}
        aria-invalid={!!error || undefined}
        aria-describedby={noteId}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
      <small
        id={noteId}
        className="modal-note"
        role={error ? 'alert' : undefined}
      >
        {error ?? help}
      </small>
    </FormField>
  );
}
function PortalSetupSteps() {
  return (
    <section
      className="preview-tool-guide portal-guide"
      aria-labelledby="portal-cloudflare-guide"
    >
      <header>
        <span className="preview-tool-logo" aria-hidden="true">
          <CloudArrowUp size={22} />
        </span>
        <div>
          <h3 id="portal-cloudflare-guide">Set up Cloudflare once</h3>
          <small>
            A named tunnel is required because quick tunnels cannot stream
            coding-tool answers.
          </small>
        </div>
      </header>
      <ol className="preview-steps" aria-label="Cloudflare tunnel setup steps">
        <li>
          <span aria-hidden="true">
            <Globe size={14} />
          </span>
          <div>
            <strong>Use a domain on Cloudflare</strong>
            <small>
              Sign in to the Cloudflare dashboard with a domain you control.
            </small>
          </div>
        </li>
        <li>
          <span aria-hidden="true">
            <CloudArrowUp size={14} />
          </span>
          <div>
            <strong>Create a named tunnel</strong>
            <small>Choose a remotely managed tunnel for that domain.</small>
          </div>
        </li>
        <li>
          <span aria-hidden="true">
            <ShareNetwork size={14} />
          </span>
          <div>
            <strong>Publish the hostname</strong>
            <small>
              Point it at the HTTP service <code>http://127.0.0.1:4034</code>,
              the desktop portal port.
            </small>
          </div>
        </li>
        <li>
          <span aria-hidden="true">
            <Key size={14} />
          </span>
          <div>
            <strong>Copy the connector token once</strong>
            <small>
              Paste only the token below. Gyblos keeps it private on this
              computer.
            </small>
          </div>
        </li>
      </ol>
    </section>
  );
}
function PortalSetupPanel({
  remote,
  update = false,
  close,
}: {
  remote: RemoteController;
  update?: boolean;
  close?(): void;
}) {
  const [publicUrl, setPublicUrl] = useState('');
  const [token, setToken] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [urlTouched, setUrlTouched] = useState(false);
  const [tokenTouched, setTokenTouched] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const urlValue = publicUrl;
  const tokenValue = token;
  const parsedUrl = parseRemotePublicUrl(urlValue);
  const parsedToken = parseRemoteAccessToken(tokenValue);
  const urlValid = update && !urlValue ? true : !!parsedUrl;
  const tokenValid = update && !tokenValue ? true : !!parsedToken;
  const changed = !update || !!urlValue || !!tokenValue;
  const valid = urlValid && tokenValid && changed;
  const showUrlError = attempted || urlTouched;
  const showTokenError = attempted || tokenTouched;
  const urlError = !showUrlError
    ? undefined
    : !urlValue
      ? update
        ? undefined
        : 'Enter the public HTTPS origin.'
      : parsedUrl
        ? undefined
        : 'Use a bare HTTPS origin, without a path or trailing slash.';
  const tokenError = !showTokenError
    ? undefined
    : !tokenValue
      ? update
        ? undefined
        : 'Paste the connector token.'
      : parsedToken
        ? undefined
        : 'Paste only the connector token, without spaces or extra text.';
  const state = remote.status?.state;
  const startAction =
    state === REMOTE_ACCESS_STATE.ERROR
      ? REMOTE_ACCESS_ACTION.RETRY
      : REMOTE_ACCESS_ACTION.ENABLE;
  const finish = () => {
    const input: RemoteSetupInput = {};
    if (urlValue) input.publicUrl = urlValue;
    if (tokenValue) input.token = tokenValue;
    setConfirming(false);
    setToken('');
    close?.();
    void remote.run(startAction, input);
  };
  const form = (
    <form
      className="ui-form portal-setup-form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        setAttempted(true);
        if (valid) setConfirming(true);
      }}
    >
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
      <PortalSetupInput
        id={update ? 'portal-update-url' : 'portal-setup-url'}
        label="Public URL"
        value={publicUrl}
        placeholder={update ? 'https://' : 'https://portal.example.com'}
        help="The bare HTTPS origin you published — no path or trailing slash."
        error={urlError}
        disabled={remote.busy}
        onChange={setPublicUrl}
        onBlur={() => setUrlTouched(true)}
      />
      {update && attempted && !urlValue && !tokenValue && (
        <Notice tone={TONE.DANGER}>
          Enter a replacement public URL or connector token, or cancel.
        </Notice>
      )}
      <PortalSetupInput
        id={update ? 'portal-update-token' : 'portal-setup-token'}
        label="Cloudflare connector token"
        type="password"
        value={token}
        help={
          update
            ? 'Paste a replacement token, or leave empty to keep the saved token.'
            : 'Paste only the token from the Cloudflare dashboard. It is never shown again.'
        }
        error={tokenError}
        disabled={remote.busy}
        maxLength={REMOTE_ACCESS.MAX_TOKEN}
        onChange={setToken}
        onBlur={() => setTokenTouched(true)}
      />
      <FormActions align="start">
        {close && <Button onClick={close}>Cancel</Button>}
        <Button
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={remote.busy}
          type="submit"
        >
          {update ? 'Review update' : 'Review sharing'}
        </Button>
      </FormActions>
    </form>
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
        {confirming && (
          <Modal
            title={update ? 'Update setup and share?' : 'Save setup and share?'}
            size="sm"
            close={() => setConfirming(false)}
          >
            <p>
              {SHARING_COPY.exposure} {SHARING_COPY.provider}
            </p>
            <FormActions>
              <Button onClick={() => setConfirming(false)}>Back</Button>
              <Button
                variant={BUTTON_VARIANT.PRIMARY}
                disabled={remote.busy}
                onClick={finish}
              >
                {update ? 'Update and start sharing' : 'Save and start sharing'}
              </Button>
            </FormActions>
          </Modal>
        )}
      </MotionPresence>
    </div>
  );
}
function TunnelSetupSummary({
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
function SharingOnline({ remote }: { remote: RemoteController }) {
  return (
    <>
      <p className="ui-help-text">
        {SHARING_COPY.exposure} {SHARING_COPY.provider}
      </p>
      <RemoteUrlField remote={remote} />
    </>
  );
}
function SharingError({ remote }: { remote: RemoteController }) {
  return (
    <>
      <Notice tone={TONE.DANGER}>
        The public address stopped responding. Your API keys still work on this
        computer.
      </Notice>
      <FormActions align="start">
        <Button
          disabled={remote.busy}
          onClick={() => void remote.run(REMOTE_ACCESS_ACTION.RETRY)}
        >
          Try again
        </Button>
      </FormActions>
    </>
  );
}
function SharingMissing({ remote }: { remote: RemoteController }) {
  return (
    <StatePanel
      title="Tunnel helper missing"
      description="This installation lacks the component that opens the public address. Reinstall Gyblos to use remote access."
      action={
        <Button
          disabled={remote.busy}
          onClick={() => void remote.run(REMOTE_ACCESS_ACTION.STATUS)}
        >
          Check again
        </Button>
      }
    />
  );
}
function SharingBar({
  remote,
  onEnable,
  onDisable,
}: {
  remote: RemoteController;
  onEnable: () => void;
  onDisable: () => void;
}) {
  const state = remote.status?.state;
  if (!state || state === REMOTE_ACCESS_STATE.BINARY_MISSING) return null;
  const tag = REMOTE_TAG[state];
  const stop = () => void remote.run(REMOTE_ACCESS_ACTION.DISABLE);
  return (
    <div className="portal-sharebar">
      <span className="portal-sharebar-state">
        <span className="pk-dot" data-tone={tag.tone} aria-hidden="true" />
        <strong>{tag.label}</strong>
      </span>
      <div className="portal-sharebar-actions">
        {state === REMOTE_ACCESS_STATE.OFF && (
          <Button
            variant={BUTTON_VARIANT.PRIMARY}
            disabled={remote.busy}
            onClick={onEnable}
          >
            Turn on sharing
          </Button>
        )}
        {state === REMOTE_ACCESS_STATE.ONLINE && (
          <Button
            className="preview-destructive"
            disabled={remote.busy}
            onClick={onDisable}
          >
            Stop sharing
          </Button>
        )}
        {state === REMOTE_ACCESS_STATE.STARTING && (
          <>
            <Button disabled>
              <InlineSpinner /> Opening…
            </Button>
            <Button disabled={remote.busy} onClick={stop}>
              Cancel
            </Button>
          </>
        )}
        {state === REMOTE_ACCESS_STATE.ERROR && (
          <Button
            disabled={remote.busy}
            onClick={() => void remote.run(REMOTE_ACCESS_ACTION.RETRY)}
          >
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}
function SharingHero({
  remote,
  onEnable,
  onDisable,
}: {
  remote: RemoteController;
  onEnable: () => void;
  onDisable: () => void;
}) {
  const [editingSetup, setEditingSetup] = useState(false);
  const state = remote.status?.state;
  if (!state) return null;
  const needsSetup = remote.status?.configured === false;
  const configured = !needsSetup;
  const editable =
    state === REMOTE_ACCESS_STATE.OFF || state === REMOTE_ACCESS_STATE.ERROR;
  return (
    <section className="ui-section" aria-labelledby="portal-sharing">
      <div className="ui-section-title">
        <h2 id="portal-sharing">Sharing</h2>
      </div>
      {configured && state !== REMOTE_ACCESS_STATE.BINARY_MISSING && (
        <SharingBar remote={remote} onEnable={onEnable} onDisable={onDisable} />
      )}
      {state === REMOTE_ACCESS_STATE.OFF && <SharingOnboarding />}
      {needsSetup && (
        <>
          <Notice tone={TONE.INFO}>
            A named Cloudflare tunnel is required before sharing can start.
          </Notice>
          <PortalSetupPanel remote={remote} />
        </>
      )}
      {configured &&
        state !== REMOTE_ACCESS_STATE.BINARY_MISSING &&
        !editingSetup && (
          <TunnelSetupSummary
            remote={remote}
            onUpdate={() => setEditingSetup(true)}
          />
        )}
      {configured && editingSetup && editable && (
        <PortalSetupPanel
          remote={remote}
          update
          close={() => setEditingSetup(false)}
        />
      )}
      {state === REMOTE_ACCESS_STATE.BINARY_MISSING && (
        <SharingMissing remote={remote} />
      )}
      {state === REMOTE_ACCESS_STATE.STARTING && (
        <p className="ui-help-text" role="status">
          <InlineSpinner /> Opening a public address…
        </p>
      )}
      {state === REMOTE_ACCESS_STATE.ERROR && <SharingError remote={remote} />}
      {state === REMOTE_ACCESS_STATE.ONLINE && (
        <SharingOnline remote={remote} />
      )}
    </section>
  );
}
function ExposureFacts({ remote }: { remote: RemoteController }) {
  const status = remote.status;
  if (!status || status.state !== REMOTE_ACCESS_STATE.ONLINE) return null;
  return (
    <section className="ui-section" aria-labelledby="portal-exposure">
      <div className="ui-section-title">
        <h2 id="portal-exposure">Exposure and activity</h2>
      </div>
      <Facts>
        <Pair label="Address" value="Public HTTPS" />
        <Pair label="Reachable from the internet" value="Yes" />
        <Pair
          label="Requests in flight"
          value={status.inFlight === null ? '—' : String(status.inFlight)}
        />
        <Pair label="Portal" value={status.ready ? 'Ready' : 'Not ready'} />
        <Pair label="Draining" value={status.draining ? 'Yes' : 'No'} />
      </Facts>
    </section>
  );
}
function SharingModals({
  view,
  remote,
  close,
}: {
  view: 'list' | 'remote-on' | 'remote-off';
  remote: RemoteController;
  close: () => void;
}) {
  return (
    <>
      <MotionPresence>
        {view === 'remote-on' && (
          <Modal title="Share through a public URL?" size="sm" close={close}>
            <p>
              {SHARING_COPY.exposure} {SHARING_COPY.provider}
            </p>
            <FormActions>
              <Button onClick={close}>Cancel</Button>
              <Button
                variant={BUTTON_VARIANT.PRIMARY}
                disabled={remote.busy}
                onClick={() => {
                  close();
                  void remote.run(REMOTE_ACCESS_ACTION.ENABLE);
                }}
              >
                Start sharing
              </Button>
            </FormActions>
          </Modal>
        )}
      </MotionPresence>
      <MotionPresence>
        {view === 'remote-off' && (
          <Modal title="Stop sharing?" size="sm" close={close}>
            <p>
              The public URL stops working right away. A request already sent
              can still count. Your API keys keep working on this computer.
            </p>
            <FormActions>
              <Button onClick={close}>Keep sharing</Button>
              <Button
                className="preview-destructive"
                disabled={remote.busy}
                onClick={() => {
                  close();
                  void remote.run(REMOTE_ACCESS_ACTION.DISABLE);
                }}
              >
                Stop sharing
              </Button>
            </FormActions>
          </Modal>
        )}
      </MotionPresence>
    </>
  );
}

export function PortalSharing({
  keys,
  remote,
  onKeys,
}: {
  keys: PortalKeysController;
  remote: RemoteController;
  onKeys: () => void;
}) {
  const { state } = keys;
  const [view, setView] = useState<'list' | 'remote-on' | 'remote-off'>('list');
  const active = state.snapshot?.keys.filter((item) => !item.revoked) ?? [];
  const online = remote.status?.state === REMOTE_ACCESS_STATE.ONLINE;
  const close = () => setView('list');
  return (
    <PagePanel>
      <div className="portal-page">
        <SharingHero
          remote={remote}
          onEnable={() => setView('remote-on')}
          onDisable={() => setView('remote-off')}
        />
        <ExposureFacts remote={remote} />
        {online && (
          <section className="ui-section" aria-labelledby="portal-keys-through">
            <div className="ui-section-title">
              <h2 id="portal-keys-through">Keys through this URL</h2>
            </div>
            <p className="ui-help-text">
              {active.length === 0
                ? 'No active keys yet — the URL stays reachable, but inference needs a key.'
                : active.length +
                  (active.length === 1
                    ? ' active key works through this URL. '
                    : ' active keys work through this URL. ')}
              Keys are created, adjusted, handed off and revoked in Keys.
            </p>
            <FormActions align="start">
              <Button onClick={onKeys}>Open Keys</Button>
            </FormActions>
          </section>
        )}
        <SharingModals view={view} remote={remote} close={close} />
      </div>
    </PagePanel>
  );
}
