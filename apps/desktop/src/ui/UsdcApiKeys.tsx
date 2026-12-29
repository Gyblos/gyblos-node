// Buyer-owned USDC key management uses shared forms and financial facts; no wallet keys enter the view.
import {
  BUYER_API_KEYS,
  type BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';

import { usdcApiNotice } from '../usdc-api-model';
import { x402Asset } from '../x402-model';
import {
  AgentTools,
  useAgentGuide,
  type ConnectTarget,
  type ToolChoice,
} from './AgentTools';
import { BuyerMissing, KeyReview } from './KeyReview';
import { Button } from './UI';
import { useUsdcApiKeys } from './useUsdcApiKeys';
import { WorkspaceLayout } from './WorkspaceLayout';

function UsdcKeyContext({
  onPayments,
  scope,
}: {
  onPayments: () => void;
  scope: BuyerKeyScope | undefined;
}) {
  return (
    <>
      <section className="ui-context-section">
        <h3>Payment method</h3>
        <strong>{scope ? x402Asset(scope) : 'USDC'}</strong>
        <p className="ui-help-text">Each key has a lifetime limit.</p>
        <Button onClick={onPayments}>Spending limits</Button>
      </section>
      <section className="ui-context-section">
        <h3>Access</h3>
        <p className="ui-help-text">
          This computer. Keep Gyblos open. The key permission and consumption
          survive a restart.
        </p>
      </section>
    </>
  );
}
export function UsdcApiKeys({
  target,
  onPayments,
  onCreateKey,
  contextOpen,
  onCloseContext,
}: {
  target?: ConnectTarget;
  onPayments: () => void;
  onCreateKey: (tool: ToolChoice) => void;
  contextOpen: boolean;
  onCloseContext: () => void;
}) {
  const api = useUsdcApiKeys();
  const { state, busy } = api;
  const snapshot = state.snapshot;
  const guide = useAgentGuide(api, target);
  const locked = busy || !!state.error || !!snapshot?.stopped;
  const notice = usdcApiNotice(state);
  return (
    <WorkspaceLayout
      context={
        <UsdcKeyContext onPayments={onPayments} scope={snapshot?.scope} />
      }
      contextOpen={contextOpen}
      onCloseContext={onCloseContext}
    >
      <div className="ui-connection-page">
        {!snapshot ? (
          <BuyerMissing onPayments={onPayments} />
        ) : (
          <>
            <KeyReview api={api} onPayments={onPayments} />
            <AgentTools
              guide={guide}
              snapshot={snapshot}
              url={state.url}
              locked={locked}
              newDisabled={
                locked || snapshot.keys.length >= BUYER_API_KEYS.MAX_KEYS
              }
              onNew={() => onCreateKey(guide.tool)}
            />
          </>
        )}
        {notice && !guide.connection.error && <p role="alert">{notice}</p>}
      </div>
    </WorkspaceLayout>
  );
}
