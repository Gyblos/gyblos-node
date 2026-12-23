import { useSyncExternalStore } from 'react';

import { RESPONSE_METRICS } from '../constants';
import { AnswerModel } from './AnswerModel';
import type { ChatController } from './chat-controller';
import type { ChatSession } from './chat-state';
import { CHAT_ROLE } from './constants';
import { X } from './Icons';
import { Facts, Pair } from './Management';
import { IconButton } from './UI';

export function ConversationDetails({
  chat,
  close,
}: {
  chat: ChatController;
  close(): void;
}) {
  const { sessions, activeId } = useSyncExternalStore(
    chat.subscribe,
    chat.getSnapshot,
  );
  const session = sessions.find((item) => item.id === activeId);
  return (
    <aside
      className="ui-context-panel preview-chat-details"
      aria-label="Conversation details"
    >
      <header className="ui-context-heading">
        <h2>Details</h2>
        <IconButton label="Close details" onClick={close}>
          <X size={16} />
        </IconButton>
      </header>
      {!session?.messages.length ? (
        <p className="ui-help-text">
          Send a message to see its model, seller and cost.
        </p>
      ) : (
        <ConversationFacts session={session} />
      )}
    </aside>
  );
}

const SPEND_DIGITS = 6;
function spentOn(answers: ChatSession['messages']) {
  const paid = answers.filter((message) => !message.model.free);
  if (!paid.length) return 'Free';
  const totals = new Map<string, number>();
  for (const { metrics } of paid)
    if (metrics?.cost)
      totals.set(
        metrics.cost.unit,
        (totals.get(metrics.cost.unit) ?? 0) + Number(metrics.cost.amount),
      );
  if (!totals.size) return 'Cost unavailable';
  const known = [...totals]
    .map(
      ([unit, amount]) =>
        amount.toLocaleString('en-US', {
          maximumFractionDigits: SPEND_DIGITS,
        }) +
        ' ' +
        unit,
    )
    .join(', ');
  return paid.every((message) => message.metrics?.cost)
    ? known
    : 'At least ' + known;
}

function ConversationFacts({ session }: { session: ChatSession }) {
  const answers =
    session?.messages.filter(
      (message) => message.role === CHAT_ROLE.ASSISTANT,
    ) ?? [];
  const last = answers.at(-1);
  const times = answers.flatMap((message) =>
    message.metrics?.responseMs == null ? [] : [message.metrics.responseMs],
  );
  const tokens = answers.map((message) => message.metrics);
  const complete =
    tokens.length > 0 &&
    tokens.every(
      (item) => item?.inputTokens != null && item?.outputTokens != null,
    );
  return (
    <Facts compact>
      <Pair
        label="Model"
        value={last ? <AnswerModel model={last.model} /> : '—'}
      />
      <Pair label="Seller" value={last?.seller ?? '—'} />
      <Pair label="Messages" value={String(session.messages.length)} />
      <Pair
        label="Tokens"
        value={
          complete
            ? tokens
                .reduce((sum, metrics) => sum + (metrics?.inputTokens ?? 0), 0)
                .toLocaleString() +
              ' in, ' +
              tokens
                .reduce((sum, metrics) => sum + (metrics?.outputTokens ?? 0), 0)
                .toLocaleString() +
              ' out'
            : '—'
        }
      />
      <Pair label="Spend" value={spentOn(answers)} />
      <Pair
        label="Avg. response"
        value={
          times.length
            ? (
                times.reduce((total, time) => total + time, 0) /
                times.length /
                RESPONSE_METRICS.MS_PER_SECOND
              ).toFixed(1) + ' s'
            : '—'
        }
      />
    </Facts>
  );
}
