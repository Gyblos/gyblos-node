import {
  Delete02Icon,
  Key01Icon,
  PlusSignIcon,
  ShieldKeyIcon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { LIMITS, PATHS } from '../constants';
import { Copy, date, Icon, Modal, Notice, useClient } from './common';
import { UI } from './constants';
import { errorText, newKey, ok, type Key } from './data';
import type { Props } from './Workspace';

function Created({ secret, close }: { secret: string; close: () => void }) {
  return (
    <Modal title="Your API key is ready" dismiss={close}>
      <p>
        Save it in your password manager or environment now. You can only see
        the full key once.
      </p>
      <div className="secret">
        <code>{secret}</code>
        <Copy text={secret} label="Copy key" />
      </div>
      <p className="muted small">
        Keep it on your server. Never put it in browser code or a public
        repository.
      </p>
      <div className="actions">
        <button className="primary" onClick={close}>
          Done
        </button>
      </div>
    </Modal>
  );
}
function KeyInputs({
  name,
  daily,
  external,
  setName,
  setDaily,
  allow,
}: {
  name: string;
  daily: string;
  external: boolean;
  setName: (name: string) => void;
  setDaily: (value: string) => void;
  allow: (value: boolean) => void;
}) {
  return (
    <>
      <label>
        Name
        <input
          autoFocus
          required
          maxLength={LIMITS.name}
          placeholder="e.g. Local development"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label>
        Daily request limit
        <input
          required
          type="number"
          inputMode="numeric"
          min="1"
          max={LIMITS.accountDaily}
          step="1"
          value={daily}
          onChange={(event) => setDaily(event.target.value)}
        />
        <small>
          Up to {LIMITS.accountDaily} requests across your account. Resets at
          midnight UTC.
        </small>
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={external}
          onChange={(event) => allow(event.target.checked)}
        />
        <span>
          Allow my external providers
          <small>
            Anyone with this key can use connected providers, including those
            added later. Your providers may charge you.
          </small>
        </span>
      </label>
    </>
  );
}
function CreateKey({ done, close }: { done: () => void; close: () => void }) {
  const { call } = useClient();
  const [name, setName] = useState('');
  const [daily, setDaily] = useState(String(LIMITS.keyDaily));
  const [external, allow] = useState(false);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function create() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await call(PATHS.keys, newKey, {
        name,
        limit: Number(daily),
        external,
      });
      setSecret(result.secret);
      done();
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setBusy(false);
    }
  }
  if (secret) return <Created secret={secret} close={close} />;
  return (
    <Modal title="Create API key" dismiss={close} busy={busy}>
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <KeyInputs
          name={name}
          setName={setName}
          daily={daily}
          setDaily={setDaily}
          external={external}
          allow={allow}
        />
        <Notice text={error} />
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </button>
          <button
            type="submit"
            className="primary"
            disabled={!name.trim() || busy}
          >
            {busy ? 'Creating…' : 'Create key'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
function Revoke({
  item,
  close,
  done,
}: {
  item: Key;
  close: () => void;
  done: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { call } = useClient();
  async function revoke() {
    setBusy(true);
    try {
      await call(PATHS.keys + '/revoke', ok, { id: item.id });
      done();
      close();
    } catch (problem) {
      setError(errorText(problem));
      setBusy(false);
    }
  }
  return (
    <Modal title="Revoke API key?" dismiss={close} busy={busy}>
      <p>
        New requests with <strong>{item.name}</strong> will stop working
        immediately. This cannot be undone.
      </p>
      <Notice text={error} />
      <div className="actions">
        <button className="secondary" onClick={close} disabled={busy}>
          Cancel
        </button>
        <button
          className="danger"
          disabled={busy}
          onClick={() => void revoke()}
        >
          Revoke key
        </button>
      </div>
    </Modal>
  );
}
function KeyTable({
  items,
  revoke,
}: {
  items: Key[];
  revoke: (item: Key) => void;
}) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>Key</th>
            <th>Access</th>
            <th>Today</th>
            <th>Last used</th>
            <th>Created</th>
            <th>
              <span className="sr">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>
                <strong>{item.name}</strong>
                <code className="sub">gyb_••••{item.tail}</code>
              </td>
              <td>
                {item.revoked ? (
                  <span className="subtle">Revoked</span>
                ) : item.external ? (
                  'Gyblos + BYOK'
                ) : (
                  'Gyblos only'
                )}
              </td>
              <td className="numeric">
                {item.used} / {item.daily}
              </td>
              <td>{date(item.lastUsed, true)}</td>
              <td>{date(item.created)}</td>
              <td>
                {!item.revoked && (
                  <button
                    className="icon-button destructive"
                    title="Revoke key"
                    aria-label={'Revoke ' + item.name}
                    onClick={() => revoke(item)}
                  >
                    <Icon icon={Delete02Icon} />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Keys({ account, refresh }: Props) {
  const [create, show] = useState(() => window.location.hash === '#keys/new');
  const [target, revoke] = useState<Key>();
  const active = account.keys.filter((key) => !key.revoked).length;
  return (
    <>
      <div className="title-row">
        <div>
          <h1>API keys</h1>
          <p>Create a separate key for each app or environment.</p>
        </div>
        <button
          className="primary"
          disabled={active >= LIMITS.keys}
          onClick={() => show(true)}
        >
          <Icon icon={PlusSignIcon} />
          Create API key
        </button>
      </div>
      <section className="panel">
        {account.keys.length ? (
          <KeyTable items={account.keys} revoke={revoke} />
        ) : (
          <div className="empty">
            <span className="symbol">
              <Icon size={UI.large} icon={Key01Icon} />
            </span>
            <h2>Create your first key</h2>
            <p>Use it to send requests from your app with the OpenAI SDK.</p>
          </div>
        )}
      </section>
      <div className="endpoint panel">
        <div>
          <h3>Base URL</h3>
          <code>{account.apiOrigin}/v1</code>
        </div>
        <Copy text={account.apiOrigin + '/v1'} label="Copy URL" />
      </div>
      <div className="hint">
        <Icon icon={ShieldKeyIcon} />
        <span>
          Gyblos only shows a new key once. To rotate a key, create a
          replacement, update your app, then revoke the old one.
        </span>
      </div>
      {create && (
        <CreateKey
          done={refresh}
          close={() => {
            show(false);
            if (window.location.hash === '#keys/new')
              window.history.replaceState(null, '', '#keys');
          }}
        />
      )}
      {target && (
        <Revoke item={target} close={() => revoke(undefined)} done={refresh} />
      )}
    </>
  );
}
