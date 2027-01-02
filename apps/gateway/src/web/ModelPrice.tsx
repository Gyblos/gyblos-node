import { FUNDING } from '../constants';
import { Confirmation } from './common';
import { Badge } from './components/ui/badge';
import { BRAND_NAMES } from './constants';
import type { Model, useChat } from './useChat';
import { creditAmount, outputLimit, priced, spendAllowed } from './view';

export function Rates({ model }: { model: Model }) {
  if (
    (!priced(model) && model.funding !== FUNDING.WELCOME) ||
    model.inputMicrosPerMillion === undefined ||
    model.outputMicrosPerMillion === undefined
  )
    return null;
  return (
    <span className="text-xs tabular-nums text-muted-foreground">
      {creditAmount(model.inputMicrosPerMillion)} input ·{' '}
      {model.cachedInputMicrosPerMillion !== undefined &&
        creditAmount(model.cachedInputMicrosPerMillion) + ' cached input · '}
      {creditAmount(model.outputMicrosPerMillion)} output per 1M tokens
    </span>
  );
}

export function FundingBadge({
  model,
  remaining,
}: {
  model: Model;
  remaining?: number;
}) {
  switch (model.funding) {
    case FUNDING.CREDITS:
      return <Badge variant="warning">Gyblos credits</Badge>;
    case FUNDING.WELCOME:
      return (
        <Badge variant="accent">
          Welcome credit
          {remaining === undefined
            ? ''
            : ' · ' + creditAmount(remaining) + ' left'}
        </Badge>
      );
    case FUNDING.FREE:
      return <Badge variant="success">Free</Badge>;
    case FUNDING.EXTERNAL:
      return (
        <Badge variant="warning">Billed by {BRAND_NAMES[model.owned_by]}</Badge>
      );
  }
}

export function Review({
  model,
  chat,
}: {
  model?: Model;
  chat: ReturnType<typeof useChat>;
}) {
  const offer = chat.review;
  if (!offer || !model) return null;
  const current = spendAllowed(model, offer);
  return (
    <Confirmation
      title={
        priced(offer)
          ? 'Spend Gyblos credits?'
          : 'Send to ' + BRAND_NAMES[offer.owned_by] + '?'
      }
      dismiss={() => chat.confirm(undefined)}
      action={current ? 'Send request' : 'Review new price'}
      confirm={() => void chat.submit(offer)}
      error={
        current ? '' : 'The price changed. Review the new price before sending.'
      }
    >
      {priced(offer) ? (
        <>
          <p>
            The full conversation will be sent to <strong>{offer.id}</strong>.
            If you stop the answer after it starts, you still pay for all of it.
          </p>
          <Rates model={offer} />
          <span className="text-xs text-muted-foreground">
            {offer.maxInputTokens
              ? 'Up to ' +
                offer.maxInputTokens.toLocaleString('en-US') +
                ' input tokens · '
              : ''}
            Up to {outputLimit(offer)} output tokens
          </span>
          <p>
            We’ll reserve up to{' '}
            <strong>{creditAmount(offer.maxChargeMicros)}</strong> from your
            credit balance for this request. We release unused credits after
            verifying usage.
          </p>
        </>
      ) : (
        <>
          The full conversation will be sent to <strong>{offer.id}</strong>{' '}
          using your connected provider key. Your provider may charge you for
          this request.
        </>
      )}
    </Confirmation>
  );
}
