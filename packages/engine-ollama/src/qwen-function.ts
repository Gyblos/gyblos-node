import type { ToolCall, ToolDefinition } from '@gyblos/protocol/tools';

import { readPythonJson } from './python-json';
import { checkedToolJson } from './tool-json';

type TextCheck = (text: string) => void;

export function qwenToolDefinition(
  tool: ToolDefinition,
  check: TextCheck = () => {},
): string {
  if (tool.description !== undefined) check(tool.description);
  const parameters = checkedToolJson(tool.parameters, check);
  const definition = JSON.stringify({
    type: 'function',
    function: {
      name: tool.name,
      ...(tool.description !== undefined
        ? { description: tool.description }
        : {}),
      parameters,
    },
  });
  return readPythonJson(definition).text;
}

export function qwenFunction(
  call: ToolCall,
  check: TextCheck = () => {},
): string {
  checkedToolJson(call.arguments, check);
  const { entries } = readPythonJson(call.arguments);
  const parameters = [...(entries ?? [])].map(([key, value]) => {
    check(`${key}>`);
    return `<parameter=${key}>\n${value.string ?? value.text}\n</parameter>\n`;
  });
  return `<function=${call.name}>\n${parameters.join('')}</function>\n`;
}
