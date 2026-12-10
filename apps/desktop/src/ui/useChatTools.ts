import { useState } from 'react';

import type { PendingSend } from './chat-send';
import { toggleToolSelection } from './chat-state';
import type { ToolId } from './tools';

export function useChatTools(connectedTools: readonly ToolId[]) {
  const [selectedTools, setSelectedTools] = useState<ToolId[]>([]);
  const [allowedTools, setAllowedTools] = useState<ToolId[]>([]);
  const [pendingSend, setPendingSend] = useState<PendingSend | null>(null);
  const chosenTools = selectedTools.filter((id) => connectedTools.includes(id));

  function toggleTool(id: ToolId) {
    setSelectedTools((previous) =>
      toggleToolSelection(previous, connectedTools, id),
    );
  }
  return {
    selectedTools,
    setSelectedTools,
    allowedTools,
    setAllowedTools,
    pendingSend,
    setPendingSend,
    chosenTools,
    toggleTool,
  };
}
