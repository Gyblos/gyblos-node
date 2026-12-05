import { useState } from 'react';

import {
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
  type RemoteAccessState,
} from '../remote-access-model';
import { BUTTON_VARIANT } from './constants';
import { CopyField, FormActions } from './Form';
import { Facts, Pair, StatePanel } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import type { PortalKeysController } from './Portal';
import {
  PORTAL_SECTION,
  PORTAL_REMOTE_COPY as REMOTE_COPY,
  RemoteUrlField,
  useRemoteAccess,
  type RemoteController,
} from './portal-shared';
import { TONE, type Tone } from './status-tone';
import { Button, InlineSpinner, PagePanel } from './UI';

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
        Share this node with people you trust. Gyblos opens a public HTTPS
        address to this computer; their coding tools use it with the API keys
        you choose, and every request still runs and pays from this computer.
      </p>
      <ul>
        <li>
          <strong>Cost</strong> — requests through your URL spend from each
          key's limit, inside your spending limit.
        </li>
        <li>
          <strong>Exposure</strong> — the address is reachable from the internet
          while sharing is on. {REMOTE_COPY.availability}
        </li>
        <li>
          <strong>Privacy</strong> — {REMOTE_COPY.privacy}
        </li>
      </ul>
      <p className="ui-help-text">
        Turning sharing on asks for confirmation first. Nothing is shared by
        opening this screen.
      </p>
    </div>
  );
}
function SharingOnline({ remote }: { remote: RemoteController }) {
  return (
    <>
      <p className="ui-help-text">
        Tools on other computers can use your API keys through this public HTTPS
        address. Requests still run and pay from this computer.
      </p>
      <RemoteUrlField remote={remote} />
      <Notice dismissible>{REMOTE_COPY.availability}</Notice>
      <Notice dismissible>{REMOTE_COPY.spending}</Notice>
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
  const state = remote.status?.state;
  if (!state) return null;
  const locked = state === REMOTE_ACCESS_STATE.OFF;
  return (
    <section
      className="ui-section"
      aria-labelledby="portal-sharing"
      data-locked={locked ? 'true' : undefined}
    >
      <div className="ui-section-title">
        <h2 id="portal-sharing">Sharing</h2>
      </div>
      {locked && (
        <Notice tone={TONE.WARNING}>
          Desktop sharing is off — these controls stay read-only until you turn
          it on.
        </Notice>
      )}
      <SharingBar remote={remote} onEnable={onEnable} onDisable={onDisable} />
      {locked && <SharingOnboarding />}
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
      <p className="ui-help-text portal-note">
        <span className="pk-dot" aria-hidden="true" />
        Keys work only while this computer is on, awake and online
      </p>
      <Notice tone={TONE.INFO}>
        Live counts and flags are grouped by key, and prompt or response content
        never appears here.
      </Notice>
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
              Gyblos opens a public HTTPS address to this computer. Tools
              elsewhere can use it with one of your API keys.
            </p>
            <Notice>{REMOTE_COPY.availability}</Notice>
            <Notice>{REMOTE_COPY.spending}</Notice>
            <Notice tone={TONE.INFO}>{REMOTE_COPY.privacy}</Notice>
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
  onKeys,
}: {
  keys: PortalKeysController;
  onKeys: () => void;
}) {
  const { state } = keys;
  const remote = useRemoteAccess();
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
