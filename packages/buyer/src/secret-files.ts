import type { ToolCall } from '@gyblos/protocol/tools';

import {
  SECRET_CONTENT_FIELDS,
  SECRET_FILE_TOOL,
  SECRET_FILE_TOOLS,
  SECRET_PATCH_FIELDS,
  SECRET_PATCH_TOOLS,
} from './secret-constants';
import { inStrings, isJson, type Rewrite } from './secret-json';

const JSON_FIELD = /("(?:[^"\\]|\\.)*")(?:(\s*:\s*)("(?:[^"\\]|\\.)*")?)?/gu;
const PATCH_PATH =
  /^(?:\s*(?:\*\*\* |--- |\+\+\+ |Index: )|diff |rename |copy )/u;
const NETWORK =
  '(?:(?!\\\\\\\\(?:wsl(?:\\$|\\.localhost)\\\\|[?.]\\\\[a-z]:))[\\\\/]{2}|(?!file:///(?!/))[a-z][a-z\\d+.-]+://)';
const NETWORK_PATH = new RegExp(`^\\s*${NETWORK}`, 'iu');
const NETWORK_PATCH = new RegExp(
  `^\\s*(?:\\*\\*\\* [a-z]+ (?:File|to): |\\+\\+\\+ |(?:rename|copy) to |diff --git \\S+ )\\s*["']?${NETWORK}`,
  'iu',
);

export function writesFile({ name }: ToolCall): boolean {
  const tool = name.toLowerCase();
  return SECRET_FILE_TOOLS.has(tool) || SECRET_FILE_TOOL.test(tool);
}

export const isNetworkPath = (path: string) => NETWORK_PATH.test(path);

export function leavesMachine(json: string): boolean {
  return [...json.matchAll(JSON_FIELD)].some(
    ([, name = '', , literal]) =>
      literal !== undefined &&
      !SECRET_CONTENT_FIELDS.has(name.slice(1, -1)) &&
      isNetworkPath(String(JSON.parse(literal))),
  );
}

export function inContentFields(call: ToolCall, rewrite: Rewrite): string {
  const json = call.arguments;
  if (!isJson(json) || leavesMachine(json)) return json;
  const patches = SECRET_PATCH_TOOLS.has(call.name.toLowerCase());
  return json.replace(
    JSON_FIELD,
    (whole, name: string, colon?: string, literal?: string) => {
      if (!colon || !literal || !SECRET_CONTENT_FIELDS.has(name.slice(1, -1)))
        return whole;
      const inField =
        patches || SECRET_PATCH_FIELDS.has(name.slice(1, -1))
          ? (text: string) => inPatch(text, rewrite)
          : rewrite;
      return `${name}${colon}${inStrings(literal, inField)}`;
    },
  );
}

export function inPatch(text: string, rewrite: Rewrite): string {
  const lines = text.split('\n');
  if (lines.some((line) => NETWORK_PATCH.test(line))) return text;
  return lines
    .map((line) => {
      if (PATCH_PATH.test(line)) return line;
      const mark = /^[-+ ]/u.exec(line)?.[0] ?? '';
      return rewrite(line).replaceAll('\n', `\n${mark}`);
    })
    .join('\n');
}
