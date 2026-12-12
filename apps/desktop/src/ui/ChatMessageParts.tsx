// Shared assistant identity and progress presentation; execution remains with each chat.
import type { ReactNode } from 'react';

import type { ModelFamily } from '@gyblos/protocol/model-family';

import { ModelMark } from './ModelMark';
import { Avatar } from './UI';

export function AssistantHeading({
  model,
  family,
  badge,
}: {
  model: string;
  family: ModelFamily | null;
  badge?: ReactNode;
}) {
  return (
    <header className="answer-heading">
      <Avatar>
        <ModelMark family={family} name={model} />
      </Avatar>
      <strong>Assistant</strong>
      <span>{model}</span>
      {badge}
    </header>
  );
}

export function AssistantProgress({
  children,
  mark,
}: {
  children: ReactNode;
  mark?: ReactNode;
}) {
  return (
    <div className="chat-progress" role="status">
      {mark ?? (
        <span className="chat-progress-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      )}
      {children}
    </div>
  );
}
