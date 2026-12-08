import { Button } from './UI';
import type { X402View } from './useX402';
import { whenExhaustedSummary } from './when-exhausted';

export function ChannelContinuation({
  buyer,
  onSettings,
}: {
  buyer: X402View;
  onSettings(): void;
}) {
  const summary = whenExhaustedSummary(buyer.state.channels);
  if (!summary) return null;
  return (
    <section className="ui-section" aria-label="Channel continuation">
      <div className="preview-settings-rows">
        <div>
          <span>
            When a channel runs out
            <small className="ui-help-text">{summary}</small>
          </span>
          <Button onClick={onSettings}>Open Settings</Button>
        </div>
      </div>
    </section>
  );
}
