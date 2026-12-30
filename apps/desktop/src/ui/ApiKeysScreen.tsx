import { useEffect, useRef, useState, type ReactNode } from 'react';

import { WELCOME_STATUS } from '@gyblos/config/desktop-login';
import {
  BUYER_API_KEYS,
  type BuyerApiKeysSnapshot,
} from '@gyblos/protocol/buyer-api-keys';

import { USDC_API_ACTION, usdcApiNotice } from '../usdc-api-model';
import { toolOfKey, type ToolChoice } from './AgentTools';
import { ApiKeyTable } from './ApiKeyTable';
import { COPY_RESULT, writeClipboardText } from './clipboard';
import { BUTTON_VARIANT } from './constants';
import { CopyAction } from './CopyButton';
import { Plus } from './Icons';
import { KeyMaker } from './KeyMaker';
import { KeyReady } from './KeyReady';
import { BuyerMissing, KeyReview } from './KeyReview';
import { Modal } from './Modal';
import { MotionPresence } from './Motion';
import { Button } from './UI';
import { UsdcApiKeyDetails } from './UsdcApiKeyDetails';
import { useUsdcApiKeys } from './useUsdcApiKeys';
import type { WelcomeCreditState } from './useWelcomeCredit';
import { WelcomeCredit } from './WelcomeCredit';

export type KeyRequest = { tool?: ToolChoice };

function Endpoint({ label, url }: { label: string; url: string }) {
  return (
    <div className="key-endpoint">
      <span>
        <small>{label}</small>
        <code>{url}</code>
      </span>
      <CopyAction
        iconOnly
        label={`Copy the ${label} URL`}
        onCopy={async () =>
          (await writeClipboardText(url, navigator.clipboard)) ===
          COPY_RESULT.COPIED
        }
      />
    </div>
  );
}

function KeyList({
  snapshot,
  url,
  locked,
  newDisabled,
  onNew,
  onConnect,
  onManage,
}: {
  snapshot: BuyerApiKeysSnapshot;
  url: string | null;
  locked: boolean;
  newDisabled: boolean;
  onNew(): void;
  onConnect(id: string, tool: ToolChoice): void;
  onManage(id: string): void;
}) {
  return (
    <>
      <header className="key-page-head">
        <p className="ui-help-text">
          Use one key for each tool. Each one has its own spending limit.
        </p>
        <Button
          className="key-cta"
          variant={BUTTON_VARIANT.PRIMARY}
          disabled={newDisabled}
          onClick={onNew}
        >
          <Plus size={16} aria-hidden="true" />
          Create API key
        </Button>
      </header>
      {url && (
        <section className="key-endpoints" aria-label="Base URLs">
          <Endpoint label="OpenAI compatible" url={url} />
          <Endpoint label="Anthropic compatible" url={new URL(url).origin} />
        </section>
      )}
      <ApiKeyTable
        snapshot={snapshot}
        locked={locked}
        onConnect={(id) => {
          const key = snapshot.keys.find((item) => item.id === id);
          onConnect(id, key ? toolOfKey(key.name) : 'other');
        }}
        onManage={onManage}
      />
    </>
  );
}

function KeyDetail({
  api,
  id,
  close,
  onConnect,
}: {
  api: ReturnType<typeof useUsdcApiKeys>;
  id: string;
  close(): void;
  onConnect(id: string, tool: ToolChoice): void;
}) {
  const key = api.state.snapshot?.keys.find((item) => item.id === id);
  return (
    <MotionPresence>
      {key && (
        <Modal title={key.name} close={close}>
          <UsdcApiKeyDetails
            api={api}
            id={id}
            onConnect={() => onConnect(id, toolOfKey(key.name))}
          />
        </Modal>
      )}
    </MotionPresence>
  );
}

type Created = {
  id: string;
  tool: ToolChoice;
  first: boolean;
};
function useKeyCreation(
  { state, run, dismissCreated }: ReturnType<typeof useUsdcApiKeys>,
  onCreated: (id: string, tool: ToolChoice) => void,
) {
  const [made, setCreated] = useState<Created>();
  const mounted = useRef(false);
  const replaced =
    !!made &&
    !!state.snapshot &&
    !state.snapshot.keys.some((key) => key.id === made.id);
  if (replaced) setCreated(undefined);
  const created = replaced ? undefined : made;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const createdId = created?.id;
  useEffect(() => {
    if (!createdId) return;
    return () => void dismissCreated(createdId);
  }, [createdId, dismissCreated]);
  async function create(
    old: BuyerApiKeysSnapshot['keys'],
    name: string,
    limitAtomic: string,
    tool: ToolChoice,
  ) {
    const result = await run({
      action: USDC_API_ACTION.CREATE,
      name,
      limitAtomic,
    });
    const key = result?.snapshot?.keys.find(
      (item) => !old.some((known) => known.id === item.id),
    );
    if (!key || !result || result.error) return;
    onCreated(key.id, tool);
    if (!mounted.current) return void dismissCreated(key.id);
    setCreated({
      id: key.id,
      tool,
      first: !old.length,
    });
  }
  return { created, create, clear: () => setCreated(undefined) };
}

function FirstKey({
  created,
  children,
}: {
  created: boolean;
  children: ReactNode;
}) {
  return (
    <section className="key-panel" aria-labelledby="first-key-heading">
      <header>
        <h2 id="first-key-heading">
          {created ? 'API key created' : 'Create your API key'}
        </h2>
        <p className="ui-help-text">
          {created
            ? 'Two steps left: copy it and connect your tool.'
            : 'Pick your tool, set a limit and start using open models in it.'}
        </p>
      </header>
      {children}
    </section>
  );
}

function KeyStep({
  api,
  snapshot,
  created,
  initialTool,
  blocked,
  create,
  onConnect,
  onDone,
}: {
  api: ReturnType<typeof useUsdcApiKeys>;
  snapshot: BuyerApiKeysSnapshot;
  created?: Created;
  initialTool?: ToolChoice;
  blocked: boolean;
  create: ReturnType<typeof useKeyCreation>['create'];
  onConnect(id: string, tool: ToolChoice): void;
  onDone(): void;
}) {
  const key = snapshot.keys.find((item) => item.id === created?.id);
  if (created && key)
    return (
      <KeyReady
        api={api}
        apiKey={key}
        scope={snapshot.scope}
        tool={created.tool}
        locked={api.busy || blockedByState(api.state)}
        onConnect={() => onConnect(key.id, created.tool)}
        onDone={onDone}
      />
    );
  return (
    <KeyMaker
      key={snapshot.scope.network + snapshot.scope.mint}
      snapshot={snapshot}
      initialTool={initialTool}
      disabled={blocked}
      busy={api.busy}
      create={(name, limit, tool) =>
        void create(snapshot.keys, name, limit, tool)
      }
    />
  );
}

const blockedByState = ({
  error,
  snapshot,
}: ReturnType<typeof useUsdcApiKeys>['state']) =>
  !!error || !!snapshot?.stopped;

function CreateDialog({
  open,
  created,
  close,
  children,
}: {
  open: boolean;
  created: boolean;
  close(): void;
  children: ReactNode;
}) {
  return (
    <MotionPresence>
      {open && (
        <Modal
          size="lg"
          title={created ? 'API key created' : 'Create an API key'}
          close={close}
        >
          {children}
        </Modal>
      )}
    </MotionPresence>
  );
}

const FULL = `You have ${BUYER_API_KEYS.MAX_KEYS} API keys, the maximum for one buyer.`;

function showsCredit(credit: WelcomeCreditState) {
  return (
    !!credit &&
    (credit.claimed || credit.credit.status === WELCOME_STATUS.ELIGIBLE)
  );
}

export function ApiKeysScreen({
  request,
  onRequestDone,
  credit,
  onPayments,
  onCreated,
  onConnect,
}: {
  request?: KeyRequest;
  onRequestDone(): void;
  credit: WelcomeCreditState;
  onPayments(): void;
  onCreated(id: string, tool: ToolChoice): void;
  onConnect(id: string, tool: ToolChoice): void;
}) {
  const api = useUsdcApiKeys();
  const { state, busy } = api;
  const { snapshot } = state;
  const { created, create, clear } = useKeyCreation(api, onCreated);
  const [creating, setCreating] = useState(!!request);
  const [detail, setDetail] = useState('');
  const notice = usdcApiNotice(state);
  const alert = notice && <p role="alert">{notice}</p>;
  if (!snapshot)
    return (
      <div className="ui-connection-page">
        <BuyerMissing onPayments={onPayments} />
        {alert}
      </div>
    );
  const blocked = blockedByState(state);
  const locked = busy || blocked;
  const full = snapshot.keys.length >= BUYER_API_KEYS.MAX_KEYS;
  const first = created ? created.first : !snapshot.keys.length;
  const close = () => {
    setCreating(false);
    clear();
    onRequestDone();
  };
  const maker = (
    <KeyStep
      api={api}
      snapshot={snapshot}
      created={created}
      initialTool={request?.tool}
      blocked={blocked || full}
      create={create}
      onConnect={onConnect}
      onDone={close}
    />
  );
  return (
    <div className="ui-connection-page">
      <KeyReview api={api} onPayments={onPayments} />
      {first ? (
        <FirstKey created={!!created}>{maker}</FirstKey>
      ) : (
        <KeyList
          snapshot={snapshot}
          url={state.url}
          locked={locked}
          newDisabled={blocked || full}
          onNew={() => setCreating(true)}
          onConnect={onConnect}
          onManage={setDetail}
        />
      )}
      {full && <p className="ui-help-text">{FULL}</p>}
      {credit && showsCredit(credit) && <WelcomeCredit {...credit} />}
      {alert}
      <CreateDialog
        open={!first && (creating || !!created)}
        created={!!created}
        close={close}
      >
        <KeyReview api={api} onPayments={onPayments} />
        {full && !created && <p role="status">{FULL}</p>}
        {maker}
        {alert}
      </CreateDialog>
      <KeyDetail
        api={api}
        id={detail}
        close={() => setDetail('')}
        onConnect={onConnect}
      />
    </div>
  );
}
