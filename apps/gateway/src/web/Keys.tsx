import { PlusSignIcon, ShieldKeyIcon } from '@hugeicons/core-free-icons';
import { useState } from 'react';

import { LIMITS, PATHS } from '../constants';
import { keyDescription } from './access';
import {
  BaseCopy,
  Confirmation,
  Icon,
  KeyCopy,
  Modal,
  Notice,
  PageHeader,
  useClient,
} from './common';
import { Alert, AlertDescription } from './components/ui/alert';
import { Button } from './components/ui/button';
import {
  Card,
  CardAction,
  CardDescription,
  CardHeader,
  CardTitle,
} from './components/ui/card';
import { DialogFooter } from './components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from './components/ui/field';
import { Input } from './components/ui/input';
import { errorText, newKey, ok, type Key } from './data';
import { KeyPermissions, type Permissions } from './KeyPermissions';
import { KeyTable } from './KeyTable';
import type { Props } from './Workspace';

function Created({ secret, close }: { secret: string; close: () => void }) {
  return (
    <Modal
      title="Your API key is ready"
      dismiss={close}
      description="Save it in a password manager or environment variable now. You can only see the full key once."
    >
      <div className="secret flex min-w-0 flex-wrap items-center gap-3 rounded-lg border bg-muted p-3">
        <code className="min-w-0 flex-1 basis-52 select-all break-all">
          {secret}
        </code>
        <KeyCopy secret={secret} />
      </div>
      <p className="text-[13px]">
        Keep it on your server. Never put it in browser code or a public
        repository.
      </p>
      <DialogFooter>
        <Button onClick={close}>Done</Button>
      </DialogFooter>
    </Modal>
  );
}
function KeyInputs({
  name,
  daily,
  access,
  account,
  setName,
  setDaily,
  allow,
}: {
  name: string;
  daily: string;
  access: Permissions;
  account: Props['account'];
  setName: (name: string) => void;
  setDaily: (value: string) => void;
  allow: (value: Permissions) => void;
}) {
  return (
    <FieldGroup className="gap-5">
      <Field>
        <FieldLabel htmlFor="key-name">Name</FieldLabel>
        <Input
          autoFocus
          required
          id="key-name"
          maxLength={LIMITS.name}
          placeholder="e.g. Local development"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="key-limit">Daily request limit</FieldLabel>
        <Input
          id="key-limit"
          required
          type="number"
          inputMode="numeric"
          min="1"
          max={LIMITS.accountDaily}
          step="1"
          value={daily}
          onChange={(event) => setDaily(event.target.value)}
          aria-describedby="limit-info"
        />
        <FieldDescription id="limit-info">
          Up to {LIMITS.accountDaily} requests across your account. Resets at
          midnight UTC.
        </FieldDescription>
      </Field>
      <KeyPermissions account={account} values={access} set={allow} />
    </FieldGroup>
  );
}
function CreateKey({
  done,
  close,
  account,
}: {
  done: () => void;
  close: () => void;
  account: Props['account'];
}) {
  const { call } = useClient();
  const [name, setName] = useState('');
  const [daily, setDaily] = useState(String(LIMITS.keyDaily));
  const [access, allow] = useState<Permissions>({
    external: false,
    managed: false,
  });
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
        external: access.external,
        ...(account.creditsEnabled && { managed: access.managed }),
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
        className="grid min-w-0 gap-5"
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
          access={access}
          account={account}
          allow={allow}
        />
        <Notice text={error} />

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </Button>
          <Button type="submit" disabled={!name.trim() || busy}>
            {busy ? 'Creating…' : 'Create key'}
          </Button>
        </DialogFooter>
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
    <Confirmation
      title="Revoke API key?"
      dismiss={close}
      busy={busy}
      danger
      error={error}
      action="Revoke key"
      confirm={() => void revoke()}
    >
      New requests with <strong>{item.name}</strong> will stop working
      immediately. This cannot be undone.
    </Confirmation>
  );
}
export function Keys(props: Props) {
  const { account, models, refresh } = props;
  const buyer = account.buyer !== false && models?.buyer !== false;
  const [create, show] = useState(() => window.location.hash === '#keys/new');
  const [target, revoke] = useState<Key>();
  const active = account.keys.filter((key) => !key.revoked).length;
  return (
    <>
      <PageHeader title="API keys" description={keyDescription(buyer, account)}>
        <Button disabled={active >= LIMITS.keys} onClick={() => show(true)}>
          <Icon icon={PlusSignIcon} data-icon="inline-start" />
          Create API key
        </Button>
      </PageHeader>
      <Card>
        <CardHeader>
          <CardTitle>Base URL</CardTitle>
          <CardDescription>
            <code className="select-all">{account.apiOrigin}/v1</code>
          </CardDescription>
          <CardAction>
            <BaseCopy origin={account.apiOrigin} />
          </CardAction>
        </CardHeader>
      </Card>
      <Card className="gap-0 py-0">
        <KeyTable {...props} buyer={buyer} revoke={revoke} />
      </Card>
      <Alert role="note">
        <Icon icon={ShieldKeyIcon} />
        <AlertDescription>
          Gyblos only shows a new key once. To rotate a key, create a
          replacement, update your app, then revoke the old one.
        </AlertDescription>
      </Alert>
      {create && (
        <CreateKey
          account={account}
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
