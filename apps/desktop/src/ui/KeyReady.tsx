import { useEffect, useRef, useState } from 'react';

import type {
  BuyerApiKeySummary,
  BuyerKeyScope,
} from '@gyblos/protocol/buyer-api-keys';

import { USDC_API_ACTION, usdcApiKeyPreview } from '../usdc-api-model';
import { toolNames, type ToolChoice } from './AgentTools';
import { BUTTON_VARIANT } from './constants';
import { Check, Copy } from './Icons';
import { KeyCard } from './KeyCard';
import { limitText } from './KeyMaker';
import { Button } from './UI';
import type { useUsdcApiKeys } from './useUsdcApiKeys';

type Api = ReturnType<typeof useUsdcApiKeys>;

function CopyStep({ api: { state, run, busy }, id }: { api: Api; id: string }) {
  const [copied, setCopied] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div>
      <h3 ref={heading} tabIndex={-1}>
        Your key is ready
      </h3>
      <p className="ui-help-text">
        Copy it now. The full key can be copied only on this step, for 10
        minutes.
      </p>
      <Button
        className="key-cta"
        variant={BUTTON_VARIANT.PRIMARY}
        disabled={busy || !state.copyable.includes(id)}
        onClick={() =>
          void run({
            action: USDC_API_ACTION.COPY_KEY,
            id,
          }).then((result) => setCopied(!!result && !result.error))
        }
      >
        {copied ? (
          <Check size={16} aria-hidden="true" />
        ) : (
          <Copy size={16} aria-hidden="true" />
        )}
        {copied ? 'Copied' : 'Copy API key'}
      </Button>
      <span className="sr-only" role="status">
        {copied ? 'API key copied' : ''}
      </span>
    </div>
  );
}

export function KeyReady({
  api,
  apiKey,
  scope,
  tool,
  locked,
  onConnect,
  onDone,
}: {
  api: Api;
  apiKey: BuyerApiKeySummary;
  scope: BuyerKeyScope;
  tool: ToolChoice;
  locked: boolean;
  onConnect(): void;
  onDone(): void;
}) {
  return (
    <div className="key-maker">
      <KeyCard
        name={apiKey.name}
        tool={tool}
        limit={limitText(apiKey.limitAtomic, scope)}
        value={usdcApiKeyPreview(apiKey)}
        created
      />
      <div className="key-ready">
        <CopyStep api={api} id={apiKey.id} />
        <div>
          <p className="ui-help-text">
            {tool === 'other'
              ? 'Next, paste the base URL and the key into your tool.'
              : `Next, let Gyblos add this key to ${toolNames[tool]}.`}
          </p>
          <div className="key-ready-actions">
            <Button
              variant={BUTTON_VARIANT.SECONDARY}
              disabled={locked}
              onClick={onConnect}
            >
              {tool === 'other'
                ? 'See the base URL'
                : 'Connect ' + toolNames[tool]}
            </Button>
            <Button onClick={onDone}>Done</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
