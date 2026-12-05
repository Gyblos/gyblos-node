import { Check, Copy } from '@phosphor-icons/react';
import { useState } from 'react';

import { usdcApiAmount as amount, USDC_API_ACTION } from '../usdc-api-model';
import { CopyField, FormActions } from './Form';
import { Modal } from './Modal';
import { Notice } from './Notice';
import {
  PORTAL_COPIED_MS,
  PORTAL_REMOTE_COPY,
  RemoteUrlField,
  useRemoteAccess,
} from './portal-shared';
import { TONE } from './status-tone';
import { Button, IconButton } from './UI';
import { NewKey } from './UsdcApiKeys';
import type { useUsdcApiKeys } from './useUsdcApiKeys';

type KeysController = ReturnType<typeof useUsdcApiKeys>;
export type KeyEntry = NonNullable<
  KeysController['state']['snapshot']
>['keys'][number];
export type KeyScope = NonNullable<
  KeysController['state']['snapshot']
>['scope'];
export function sharedAmount(key: KeyEntry) {
  return String(
    BigInt(key.limitAtomic) -
      BigInt(key.spentAtomic) -
      BigInt(key.reservedAtomic),
  );
}
export function SessionCopy({
  copy,
  disabled,
}: {
  copy: () => Promise<boolean>;
  disabled?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label="Copy API key"
      title={copied ? 'Copied' : 'Copy API key'}
      disabled={disabled}
      onClick={() => {
        void copy().then((done) => {
          if (!done) return;
          setCopied(true);
          setTimeout(() => setCopied(false), PORTAL_COPIED_MS);
        });
      }}
    >
      {copied ? <Check size={14} weight="bold" /> : <Copy size={14} />}
    </IconButton>
  );
}
export function HandoffOnline({
  item,
  scope,
  remote,
  copyable,
  locked,
  copyKey,
}: {
  item: KeyEntry;
  scope: KeyScope;
  remote: ReturnType<typeof useRemoteAccess>;
  copyable: boolean;
  locked: boolean;
  copyKey: (id: string) => Promise<boolean>;
}) {
  return (
    <>
      <p className="ui-help-text">
        These work as the Base URL and API key in any coding tool. The address
        is public; the key is the secret — send it privately.
      </p>
      <RemoteUrlField remote={remote} />
      {copyable ? (
        <CopyField
          label="API key"
          id="portal-share-secret"
          secret
          value=""
          actionLabel="Copy API key"
          disabled={locked}
          onCopy={() => copyKey(item.id)}
        />
      ) : (
        <Notice>
          This key's secret is only available in the app session that created
          it. Create a new key to hand off access.
        </Notice>
      )}
      <Notice tone={TONE.INFO}>
        Include this when you hand off the key: “This endpoint is run by the
        person who gave you this key. Your prompts and responses pass through
        their computer and can technically be read by them and by the seller
        that answers. If the endpoint uses a tunnel provider, the provider can
        technically see them too, and your key.”
      </Notice>
      <Notice>
        {'Anyone with both can spend up to ' +
          amount(sharedAmount(item), scope) +
          ' more with this key. ' +
          PORTAL_REMOTE_COPY.availability}
      </Notice>
      <Notice tone={TONE.INFO}>{PORTAL_REMOTE_COPY.privacy}</Notice>
    </>
  );
}
export function HandoffOffline({ close }: { close: () => void }) {
  return (
    <>
      <p className="ui-help-text">
        Handing off pairs this key with your public URL, and sharing is off —
        there is no public URL yet.
      </p>
      <Notice tone={TONE.INFO}>
        Start sharing first; the handoff then shows the Base URL and this key
        together.
      </Notice>
      <FormActions>
        <Button onClick={close}>Cancel</Button>
      </FormActions>
    </>
  );
}
export function NewKeyModal({
  scope,
  snapshot,
  online,
  locked,
  close,
  run,
  onCreated,
}: {
  scope: KeyScope;
  snapshot: NonNullable<KeysController['state']['snapshot']>;
  online: boolean;
  locked: boolean;
  close: () => void;
  run: KeysController['run'];
  onCreated: (id: string, share: boolean) => void;
}) {
  return (
    <Modal title="Create an access key" close={close}>
      <NewKey
        scope={scope}
        disabled={locked}
        create={(name, limitAtomic) => {
          void run({
            action: USDC_API_ACTION.CREATE,
            name,
            limitAtomic,
          }).then((result) => {
            const created = result?.snapshot?.keys.find(
              (candidate) =>
                !snapshot.keys.some((old) => old.id === candidate.id),
            );
            if (created && !result?.error) onCreated(created.id, online);
          });
        }}
      />
    </Modal>
  );
}
