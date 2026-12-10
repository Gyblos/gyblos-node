import { ChatCircle, Code, Sparkle } from '@phosphor-icons/react';

import { ConnectEntry } from './ConnectEntry';
import { BUTTON_VARIANT } from './constants';
import { SIGNAL_STATE, SignalMark } from './Signal';
import { Button } from './UI';

const QUICK_PROMPTS = [
  {
    icon: Sparkle,
    text: 'Explain an idea',
    prompt: 'Explain how neural networks learn, using a simple example.',
  },
  {
    icon: Code,
    text: 'Build something',
    prompt: 'Help me plan a small project I can build this weekend.',
  },
  {
    icon: ChatCircle,
    text: 'Think it through',
    prompt: 'Help me think through an idea step by step.',
  },
];

export function ChatEmptyState({
  online,
  pulse,
  open,
}: {
  online: boolean;
  pulse: boolean;
  open(): void;
}) {
  return (
    <div className="chat-start">
      <SignalMark
        state={
          !online
            ? SIGNAL_STATE.PAUSED
            : pulse
              ? SIGNAL_STATE.CONNECTING
              : SIGNAL_STATE.IDLE
        }
      />
      <h2>Start a conversation</h2>
      <p>Choose how to pay. Keep the conversation.</p>
      <ConnectEntry open={open} />
    </div>
  );
}

export function ChatQuickPrompts({
  disabled,
  pick,
}: {
  disabled: boolean;
  pick(prompt: string): void;
}) {
  return (
    <div className="quick-actions" aria-label="Suggested prompts">
      {QUICK_PROMPTS.map((item) => (
        <Button
          variant={BUTTON_VARIANT.SECONDARY}
          key={item.text}
          disabled={disabled}
          onClick={() => pick(item.prompt)}
        >
          <item.icon size={16} />
          {item.text}
        </Button>
      ))}
    </div>
  );
}
