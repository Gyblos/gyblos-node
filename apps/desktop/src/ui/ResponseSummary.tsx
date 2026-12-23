import { RESPONSE_METRICS } from '../constants';
import { generationSpeed } from '../response-metrics';
import type { ChatMessage } from './chat-state';

export function ResponseSummary({ message }: { message: ChatMessage }) {
  const { metrics, model, seller } = message;
  const speed = generationSpeed(metrics);
  const input = metrics?.inputTokens ?? null;
  const output = metrics?.outputTokens ?? null;
  const responseMs = metrics?.responseMs ?? null;
  const cost = metrics?.cost
    ? metrics.cost.amount + ' ' + metrics.cost.unit
    : 'Cost unavailable';
  return (
    <div className="preview-response-summary">
      {seller && <span>{seller}</span>}
      {speed !== null && <span>{speed.toFixed(1)} tok/s</span>}
      {input !== null && output !== null && (
        <span title={`${input} input, ${output} output`}>
          {(input + output).toLocaleString('en-US')} tokens
        </span>
      )}
      {responseMs !== null && (
        <span title="Response time">
          {(responseMs / RESPONSE_METRICS.MS_PER_SECOND).toFixed(2)} s
        </span>
      )}
      <span title="Response cost">{model.free ? 'Free' : cost}</span>
    </div>
  );
}
