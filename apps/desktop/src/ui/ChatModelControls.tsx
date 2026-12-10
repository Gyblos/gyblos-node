import { ArrowUp, Square } from '@phosphor-icons/react';
import type { ComponentProps, ReactNode } from 'react';

import { PAYMENT_METHOD } from '../constants';
import { chatPaymentLabel } from '../network-view';
import { chatNetworkOptions } from './announced-models';
import type { ChatSession } from './chat-state';
import { ToolsDropdown } from './ChatTools';
import { ModelDropdown, type ModelOption } from './ModelDropdown';
import { ReasoningDropdown } from './ReasoningDropdown';
import { IconButton } from './UI';
import type { X402View } from './useX402';

type Props = {
  model: ModelOption;
  models: readonly ModelOption[];
  networkOnly: boolean;
  buyerId: string;
  onSelectModel(id: string): void;
  onDefaultModel?(): void;
  autoModels?: readonly string[];
  onAutoModel?: (name: string) => void;
  paidAuto: boolean | undefined;
  onBrowse(): void;
  funding?: ComponentProps<typeof ModelDropdown>['funding'];
  refreshFunding?: ComponentProps<typeof ModelDropdown>['refreshFunding'];
  reasoning: Omit<ComponentProps<typeof ReasoningDropdown>, 'onChange'> | null;
  onReasoning: ComponentProps<typeof ReasoningDropdown>['onChange'];
  tools: ComponentProps<typeof ToolsDropdown>;
  paymentControl: ReactNode;
};

export function ChatModelControls({
  model,
  models,
  networkOnly,
  buyerId,
  onSelectModel,
  onDefaultModel,
  autoModels,
  onAutoModel,
  paidAuto,
  onBrowse,
  funding,
  refreshFunding,
  reasoning,
  onReasoning,
  tools,
  paymentControl,
}: Props) {
  return (
    <div className="composer-leading">
      <ModelDropdown
        model={model}
        models={networkOnly ? chatNetworkOptions(models) : models}
        onSelect={(id) => {
          if (networkOnly && id === buyerId) onDefaultModel?.();
          else onSelectModel(id);
        }}
        onBrowse={onBrowse}
        auto={
          networkOnly && paidAuto !== undefined && onAutoModel
            ? {
                buyerModels: autoModels ?? [],
                paid: paidAuto,
                choose: onAutoModel,
              }
            : undefined
        }
        networkOnly={networkOnly}
        funding={funding}
        refreshFunding={refreshFunding}
      />
      {reasoning && (
        <ReasoningDropdown
          support={reasoning.support}
          value={reasoning.value}
          onChange={onReasoning}
        />
      )}
      <ToolsDropdown
        selected={tools.selected}
        connected={tools.connected}
        unavailable={tools.unavailable}
        onToggle={tools.onToggle}
        onBrowse={tools.onBrowse}
      />
      {paymentControl}
    </div>
  );
}

export function ChatComposerActions({
  session,
  usingX402,
  x402Ready,
  policy,
  busy,
  free,
  canSend,
  onStop,
}: {
  session: ChatSession;
  usingX402: boolean;
  x402Ready: boolean | undefined;
  policy: X402View['state']['policy'] | undefined;
  busy: boolean;
  free: boolean;
  canSend: boolean;
  onStop(): void;
}) {
  const canStop = Boolean(
    session.run ||
    (session.paymentRun &&
      session.messages.at(-1)?.paymentMethod === PAYMENT_METHOD.USDC),
  );
  return (
    <div className="composer-actions">
      <span>
        {session.paymentRun
          ? 'Generating…'
          : usingX402
            ? x402Ready
              ? policy
                ? chatPaymentLabel(policy)
                : 'x402'
              : 'Authorize in Billing'
            : busy
              ? 'Esc to stop'
              : free
                ? 'No credits needed'
                : 'Uses wallet balance'}
      </span>
      <IconButton
        variant={canStop ? 'secondary' : 'primary'}
        className="ui-composer-action"
        type={canStop ? 'button' : 'submit'}
        label={canStop ? 'Stop response' : 'Send message'}
        data-busy={canStop}
        onClick={
          canStop
            ? (event) => {
                event.preventDefault();
                onStop();
              }
            : undefined
        }
        disabled={!canStop && (!session.draft.trim() || !canSend)}
      >
        <span className="composer-send-glyph" aria-hidden="true">
          <ArrowUp size={16} weight="bold" />
        </span>
        <span className="composer-stop-glyph" aria-hidden="true">
          <Square size={14} weight="fill" />
        </span>
      </IconButton>
    </div>
  );
}
