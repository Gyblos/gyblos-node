import { useState } from 'react';

import { LIMITS, PATHS, type External } from '../constants';
import { Confirmation, Modal, Notice, useClient } from './common';
import { Button } from './components/ui/button';
import { DialogFooter } from './components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from './components/ui/field';
import { Input } from './components/ui/input';
import { BRAND_NAMES, EXAMPLE_NAMES } from './constants';
import { errorText, ok, type Connection } from './data';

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
    <FieldGroup className="gap-5">
      <Field>
        <FieldLabel htmlFor="provider-model">Model ID</FieldLabel>
        <Input
          id="provider-model"
          aria-describedby="model-hint"
          required
          autoComplete="off"
          spellCheck={false}
          placeholder={EXAMPLE_NAMES[provider]}
          maxLength={LIMITS.modelLen - provider.length - 1}
          value={model}
          onChange={(event) => setModel(event.target.value)}
        />
        <FieldDescription id="model-hint">
          Only this exact model will be available. Use the ID from your
          provider.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="provider-key">{name} API key</FieldLabel>
        <Input
          id="provider-key"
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
      </Field>
    </FieldGroup>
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
    <DialogFooter>
      {current && (
        <Button
          type="button"
          className="sm:mr-auto"
          variant="destructive"
          disabled={busy}
          onClick={remove}
        >
          Disconnect
        </Button>
      )}
      <Button type="button" variant="outline" disabled={busy} onClick={close}>
        Cancel
      </Button>
      <Button type="submit" disabled={busy || !ready}>
        {busy ? 'Saving…' : current ? 'Replace' : 'Save connection'}
      </Button>
    </DialogFooter>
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
function useConnection({ provider, current, close, refresh }: Settings) {
  const { call } = useClient();
  const [model, setModel] = useState(current?.model ?? '');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [remove, setRemove] = useState(false);
  function confirm(value: boolean) {
    setError('');
    setRemove(value);
  }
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

  return {
    model,
    setModel,
    secret,
    setSecret,
    busy,
    error,
    remove,
    confirm,
    save,
  };
}

export function ProviderDialog(props: Settings) {
  const { provider, current, close } = props;
  const name = BRAND_NAMES[provider];
  const {
    model,
    setModel,
    secret,
    setSecret,
    busy,
    error,
    remove,
    confirm,
    save,
  } = useConnection(props);
  if (remove)
    return (
      <Confirmation
        title={'Disconnect ' + name + '?'}
        dismiss={() => confirm(false)}
        cancel="Back"
        action="Disconnect"
        danger
        busy={busy}
        error={error}
        confirm={() => void save()}
      >
        Gyblos will remove this connection and its stored credential. Keys using
        this model will stop working. You can still revoke the original key with{' '}
        {name}.
      </Confirmation>
    );
  return (
    <Modal
      title={(current ? 'Manage ' : 'Connect ') + name}
      dismiss={close}
      busy={busy}
      description={
        'Gyblos stores your key encrypted and decrypts it to forward requests. ' +
        name +
        ' handles your data and bills your account.'
      }
    >
      <form
        className="grid min-w-0 gap-5"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <ProviderInputs
          current={current}
          provider={provider}
          secret={secret}
          model={model}
          setSecret={setSecret}
          setModel={setModel}
        />
        <p className="text-[13px]">
          Saving does not call the provider. Requests to this model require a
          Gyblos key with external access, or your approval in Playground.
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
