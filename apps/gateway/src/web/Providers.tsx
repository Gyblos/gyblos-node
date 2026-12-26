import {
  AiCloud01Icon,
  ArrowRight02Icon,
  Plug01Icon,
  PlusSignIcon,
  ShieldKeyIcon,
} from '@hugeicons/core-free-icons';
import { useState } from 'react';

import {
  FUNDING,
  LIMITS,
  PATHS,
  PROVIDER_URLS,
  PROVIDERS,
  type External,
} from '../constants';
import { isExternal } from '../contract';
import { Copy, Icon, Modal, Notice, useClient } from './common';
import { BRAND_NAMES, EXAMPLE_NAMES, UI } from './constants';
import { errorText, ok, type Connection } from './data';
import { Welcome } from './Welcome';
import type { Props } from './Workspace';

interface Settings {
  provider: External;
  current?: Connection;
  close: () => void;
  refresh: () => void;
}
function ProviderInputs({
  current,
  provider,
  model,
  secret,
  setModel,
  setSecret,
}: Pick<Settings, 'current' | 'provider'> & {
  model: string;
  secret: string;
  setModel: (value: string) => void;
  setSecret: (value: string) => void;
}) {
  const name = BRAND_NAMES[provider];
  return (
    <>
      <label>
        Model ID
        <input
          aria-label="Model ID"
          aria-describedby="model-hint"
          type="text"
          required
          spellCheck={false}
          placeholder={EXAMPLE_NAMES[provider]}
          maxLength={LIMITS.modelLen - provider.length - 1}
          value={model}
          onChange={(event) => setModel(event.target.value)}
        />
        <small id="model-hint">
          Only this exact model will be available. Use the ID from your
          provider.
        </small>
      </label>
      <label>
        {name} API key
        <input
          required
          type="password"
          autoComplete="new-password"
          placeholder={
            current
              ? 'Enter a key to replace ••••' + current.tail
              : 'Paste provider key'
          }
          minLength={LIMITS.connectionKeyMin}
          maxLength={LIMITS.connectionKeyMax}
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
        />
      </label>
    </>
  );
}
function Remove({
  name,
  close,
  busy,
  error,
  confirm,
  save,
}: {
  name: string;
  close: () => void;
  busy: boolean;
  error: string;
  confirm: (value: boolean) => void;
  save: () => Promise<void>;
}) {
  return (
    <Modal title={'Disconnect ' + name + '?'} dismiss={close} busy={busy}>
      <p>
        Gyblos will remove this connection and its stored credential. Keys using
        this model will stop working. You can still revoke the original key with{' '}
        {name}.
      </p>
      <Notice text={error} />
      <div className="actions">
        <button
          className="secondary"
          disabled={busy}
          onClick={() => confirm(false)}
        >
          Back
        </button>
        <button className="danger" disabled={busy} onClick={() => void save()}>
          Disconnect
        </button>
      </div>
    </Modal>
  );
}
function Actions({
  current,
  close,
  remove,
  busy,
  ready,
}: Pick<Settings, 'current' | 'close'> & {
  remove: () => void;
  busy: boolean;
  ready: boolean;
}) {
  return (
    <div className="actions">
      {current && (
        <button
          type="button"
          className="text destructive push"
          disabled={busy}
          onClick={remove}
        >
          Disconnect
        </button>
      )}
      <button
        className="secondary"
        type="button"
        disabled={busy}
        onClick={close}
      >
        Cancel
      </button>
      <button type="submit" className="primary" disabled={busy || !ready}>
        {busy ? 'Saving…' : current ? 'Replace' : 'Save connection'}
      </button>
    </div>
  );
}
async function saveConnection(
  call: ReturnType<typeof useClient>['call'],
  provider: Settings['provider'],
  model: string,
  secret: string,
) {
  return call(PATHS.connect, ok, {
    provider,
    secret: secret.trim(),
    model: model.trim(),
  });
}
function Configure({ provider, current, close, refresh }: Settings) {
  const { call } = useClient();
  const [model, setModel] = useState(current?.model ?? '');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [remove, confirm] = useState(false);
  const name = BRAND_NAMES[provider];
  async function save() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (remove) await call(PATHS.connect + '/delete', ok, { provider });
      else await saveConnection(call, provider, model, secret);
      setSecret('');
      refresh();
      close();
    } catch (problem) {
      setBusy(false);
      setError(errorText(problem));
    }
  }
  if (remove)
    return (
      <Remove
        name={name}
        close={close}
        busy={busy}
        error={error}
        confirm={confirm}
        save={save}
      />
    );
  return (
    <Modal
      title={(current ? 'Manage ' : 'Connect ') + name}
      dismiss={close}
      busy={busy}
    >
      <form
        className="fields"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <p>
          Use an API key issued by {name}. Gyblos stores it encrypted and
          decrypts it to forward requests. {name} handles your data and bills
          your account.
        </p>
        <ProviderInputs
          current={current}
          provider={provider}
          secret={secret}
          model={model}
          setSecret={setSecret}
          setModel={setModel}
        />
        <p className="small muted">
          Saving does not call the provider. Requests to this model require an
          API key with external access, or your approval in Playground.
        </p>
        <Notice text={error} />
        <Actions
          current={current}
          close={close}
          remove={() => confirm(true)}
          busy={busy}
          ready={!!model.trim() && !!secret.trim()}
        />
      </form>
    </Modal>
  );
}
function Native(props: Props) {
  const native =
    props.models?.data.filter((model) => model.owned_by === PROVIDERS.GYBLOS) ??
    [];
  return (
    <section className="panel native">
      <div className="provider-line">
        <div className="symbol">
          <img src="/vortex.png" alt="" />
        </div>
        <div className="grow">
          <h2>Gyblos</h2>
          <p>
            {native.length
              ? native.length +
                ' available ' +
                (native.length === 1 ? 'model' : 'models')
              : 'No models currently available'}
          </p>
        </div>
        <a className="secondary" href="#playground">
          Playground
          <Icon icon={ArrowRight02Icon} />
        </a>
      </div>
      {native.map((item) => (
        <div className="model-line" key={item.id}>
          <code>{item.id}</code>
          <span>
            {item.funding === FUNDING.WELCOME ? 'Welcome credit' : 'Free'}
          </span>
          <Copy text={item.id} compact label={'Copy ' + item.id} />
        </div>
      ))}
      <Welcome {...props} />
    </section>
  );
}
function List({
  find,
  select,
}: {
  find: (name: string) => Connection | undefined;
  select: (name: External) => void;
}) {
  return (
    <section className="panel providers">
      {Object.keys(PROVIDER_URLS)
        .filter(isExternal)
        .map((provider) => {
          const current = find(provider);
          const name = BRAND_NAMES[provider];
          const id = provider + '/' + current?.model;
          return (
            <div key={provider} className="provider-line">
              <div className="symbol">
                <Icon
                  icon={current ? Plug01Icon : AiCloud01Icon}
                  size={UI.large}
                />
              </div>
              <div className="grow">
                <h3>
                  {name}
                  {current && (
                    <span className="mono small">••••{current.tail}</span>
                  )}
                </h3>
                {current ? (
                  <div className="connection">
                    <code>{id}</code>
                    <Copy text={id} compact label={'Copy ' + name + ' model'} />
                  </div>
                ) : (
                  <p>Use your {name} API key</p>
                )}
              </div>
              <button
                className="secondary"
                aria-label={(current ? 'Manage ' : 'Connect ') + name}
                onClick={() => select(provider)}
              >
                {!current && <Icon icon={PlusSignIcon} size={UI.small} />}
                {current ? 'Manage' : 'Connect'}
              </button>
            </div>
          );
        })}
    </section>
  );
}
export function Providers(props: Props) {
  const [active, select] = useState<External>();
  const find = (name: string) =>
    props.account.connections.find((item) => item.provider === name);
  return (
    <>
      <div className="title-row">
        <div>
          <h1>Providers</h1>
          <p>Choose which services your apps can reach through Gyblos.</p>
        </div>
      </div>
      <Native {...props} />
      <div className="section-head">
        <h2>Bring your own key</h2>
        <p>
          Route to a specific provider by using its model prefix. No automatic
          fallback.
        </p>
      </div>
      <List find={find} select={select} />
      <div className="hint">
        <Icon icon={ShieldKeyIcon} />
        <span>
          External requests go directly from the gateway to the selected
          provider. Your provider key is never passed to a Gyblos seller.
          Configure spending limits with the provider.
        </span>
      </div>
      {active && (
        <Configure
          provider={active}
          current={find(active)}
          close={() => select(undefined)}
          refresh={props.refresh}
        />
      )}
    </>
  );
}
