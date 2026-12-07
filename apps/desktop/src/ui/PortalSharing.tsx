import { useState } from 'react';

import {
  REMOTE_ACCESS_ACTION,
  REMOTE_ACCESS_STATE,
  type RemoteAccessState,
} from '../remote-access-model';
import { BUTTON_VARIANT } from './constants';
import { FormActions } from './Form';
import { Facts, Pair, StatePanel } from './Management';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Notice } from './Notice';
import type { PortalKeysController } from './Portal';
import { RemoteUrlField, type RemoteController } from './portal-shared';
import { SHARING_COPY } from './portal-sharing-copy';
import { PortalSetupPanel, TunnelSetupSummary } from './PortalSetup';
import { SharingOnboarding } from './PortalSetupGuide';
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
function SharingError({
  remote,
  configured,
}: {
  remote: RemoteController;
  configured: boolean;
}) {
  return (
    <>
      <Notice tone={TONE.DANGER}>
        {configured ? (
          <>
            The public address stopped responding. Your API keys still work on
            this computer. Try again with the saved pair.
          </>
        ) : (
          <>
            The setup was not saved, so sharing did not start. Your API keys
            still work on this computer. Check the tunnel values and submit them
            again.
          </>
        )}
      </Notice>
      {configured && (
        <FormActions align="start">
          <Button
            disabled={remote.busy}
            onClick={() => void remote.run(REMOTE_ACCESS_ACTION.RETRY)}
          >
            Try again
          </Button>
        </FormActions>
      )}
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
      {needsSetup && state !== REMOTE_ACCESS_STATE.ERROR && (
        <Notice tone={TONE.INFO}>
          A named Cloudflare tunnel is required before sharing can start.
        </Notice>
      )}
      {needsSetup && <PortalSetupPanel remote={remote} />}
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
      {state === REMOTE_ACCESS_STATE.ERROR && (
        <SharingError remote={remote} configured={configured} />
      )}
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
