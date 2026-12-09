import { Clock, Plus } from '@phosphor-icons/react';

import { Button, IconButton } from './UI';

export function ChatToolbar({
  visible,
  disabled,
  history,
  fresh,
}: {
  visible: boolean;
  disabled: boolean;
  history(): void;
  fresh(): void;
}) {
  return (
    <div className="chat-toolbar" hidden={!visible}>
      <div className="chat-tools">
        <Button
          aria-label="Recent conversations"
          disabled={disabled}
          onClick={history}
        >
          <Clock size={16} />
          <span>History</span>
        </Button>
        <IconButton label="Start a new chat" onClick={fresh}>
          <Plus size={16} />
        </IconButton>
      </div>
    </div>
  );
}
