import { FREE_CHAT_ROLES } from '@gyblos/protocol/constants';
import {
  TOOL_ROLE,
  type ToolCall,
  type ToolChatMessage,
  type ToolDefinition,
} from '@gyblos/protocol/tools';

import { TOKEN_SAMPLES } from './token-samples';

export interface Conversation {
  messages: ToolChatMessage[];
  tools?: ToolDefinition[];
}
interface Step {
  name: string;
  input: Record<string, string>;
  output: string;
}

const PIECE = 900;
const SHORT_TURNS = 201;
const { SYSTEM, USER, ASSISTANT } = FREE_CHAT_ROLES;

const said = (role: typeof USER | typeof ASSISTANT, content: string) => ({
  role,
  content,
});
const text = (description: string) => ({ type: 'string', description });
const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
): ToolDefinition => ({
  name,
  description,
  parameters: JSON.stringify({
    type: 'object',
    properties,
    required: Object.keys(properties).slice(0, 1),
    additionalProperties: false,
  }),
});

const path = text('Path of the file, from the root of the project.');
export const AGENT_TOOLS = [
  tool('read', 'Read a file and return its lines with their numbers.', {
    path,
    offset: { type: 'integer', minimum: 1, description: 'First line.' },
    limit: { type: 'integer', minimum: 1, maximum: 2000 },
  }),
  tool('write', 'Write a whole file. It replaces the file if it exists.', {
    path,
    content: text('The full content of the file.'),
  }),
  tool('edit', 'Replace one exact text of a file with another one.', {
    path,
    old_text: text('Text to replace. It must appear once.'),
    new_text: text('Text to put in its place.'),
  }),
  tool('bash', 'Run a command and return what it printed.', {
    command: text('The command.'),
    timeout_ms: { type: 'integer', minimum: 1, maximum: 600_000 },
  }),
  tool('search', 'Find a pattern in the files of the project.', {
    pattern: text('Regular expression.'),
    path,
    mode: { type: 'string', enum: ['lines', 'files', 'count'] },
  }),
  tool('list', 'List the files of a folder.', { path }),
  tool('fetch', 'Read a page and return its text.', {
    url: text('Address of the page.'),
  }),
  tool('plan', 'Keep the list of steps of the task.', {
    steps: {
      type: 'array',
      items: {
        type: 'object',
        properties: { title: text('Step.'), done: { type: 'boolean' } },
        required: ['title', 'done'],
      },
    },
  }),
] as const;
const smallTools = (count: number) =>
  Array.from({ length: count }, (_, index) => tool(`f${index}`, '', {}));
const LONG_NAME =
  'mcp__browser_automation_server__click_element_by_accessible_name';

const SMALL_ARGUMENTS = Object.fromEntries(
  Array.from('abcdefghijklmnop', (name, index) => [name, String(index)]),
);

const longId = (index: number) =>
  `call_${(index * 7_919 + 1_000_003).toString(36).repeat(5)}`.slice(0, 29);

function agent(
  steps: readonly Step[],
  parallel: number,
  tools: readonly ToolDefinition[] = AGENT_TOOLS,
  callId: (index: number) => string = longId,
): Conversation {
  const messages: ToolChatMessage[] = [
    { role: SYSTEM, content: 'You are a coding agent. Use the tools.' },
    said(USER, 'Fix the failing test and explain what was wrong.'),
  ];
  for (let at = 0; at < steps.length; at += parallel) {
    const turn = steps.slice(at, at + parallel);
    const toolCalls: ToolCall[] = turn.map(({ name, input }, index) => ({
      id: callId(at + index),
      name,
      arguments: JSON.stringify(input),
    }));
    messages.push(
      { role: ASSISTANT, content: '', toolCalls },
      ...turn.map(({ output }, index): ToolChatMessage => ({
        role: TOOL_ROLE,
        content: output,
        toolCallId: toolCalls[index]!.id,
      })),
    );
  }
  return { messages, tools: [...tools] };
}

const pieces = (sample: string) =>
  Array.from({ length: Math.ceil(sample.length / PIECE) }, (_, index) =>
    sample.slice(index * PIECE, (index + 1) * PIECE),
  );
const reads = (samples: readonly string[]) =>
  samples.flatMap(pieces).map((output, index) => ({
    name: 'read',
    input: { path: `src/part-${index}.ts` },
    output,
  }));
const writes = (samples: readonly string[]) =>
  samples.flatMap(pieces).map((content, index) => ({
    name: 'write',
    input: { path: `out/part-${index}.txt`, content },
    output: 'ok',
  }));
const turns = (contents: readonly string[]): Conversation => ({
  messages: contents.map((content, index) =>
    said(index % 2 ? ASSISTANT : USER, content),
  ),
});
const {
  code,
  csv,
  svg,
  hex,
  base64,
  uuids,
  json,
  numbers,
  symbols,
  emoji,
  english,
  spanish,
  chinese,
  russian,
  hindi,
  japanese,
  korean,
  arabic,
  thai,
} = TOKEN_SAMPLES;
const HTML = Array.from(
  { length: 60 },
  (_, row) =>
    `<tr class="row"><td>${row}</td><td><a href="/item/${row}?a=1&b=2">Item ${row}</a></td></tr>`,
).join('\n');
const DENSE = [csv, svg, hex, base64, uuids, numbers, symbols];
const LANGUAGES = [
  spanish,
  chinese,
  russian,
  hindi,
  japanese,
  korean,
  arabic,
  thai,
];

export const CONVERSATIONS = {
  oneWord: turns(['hi']),
  oneWordWithTools: { ...turns(['hi']), tools: [...AGENT_TOOLS] },
  oneWordWithSmallTools: { ...turns(['hi']), tools: smallTools(12) },
  oneWordWithManyTools: { ...turns(['hi']), tools: smallTools(100) },
  shortTurns: turns(
    Array.from({ length: SHORT_TURNS }, (_, index) =>
      index % 2 ? 'Done.' : 'go',
    ),
  ),
  longCode: turns([...Array.from({ length: 24 }, () => code), 'Review it.']),
  longDense: turns(DENSE.flatMap(pieces).concat('Sum it.').slice(-15)),
  languages: turns([...LANGUAGES, english]),
  readsCode: agent(reads(Array.from({ length: 12 }, () => code)), 1),
  readsDense: agent(reads(DENSE), 4),
  readsLanguages: agent(reads([...LANGUAGES, emoji]), 3),
  writesDense: agent(writes([csv, svg, json, base64]), 1),
  writesCode: agent(writes([code, code, code]), 1),
  writesHtml: agent(writes([HTML]), 1),
  readsLongLanguages: agent(
    reads(Array.from({ length: 6 }, () => LANGUAGES).flat()),
    1,
  ),
  writesChinese: agent(writes(Array.from({ length: 12 }, () => chinese)), 1),
  tinyCalls: agent(
    Array.from({ length: 400 }, () => ({ name: 'ls', input: {}, output: '' })),
    1,
    [tool('ls', 'List.', {})],
    String,
  ),
  manyArguments: agent(
    Array.from({ length: 100 }, () => ({
      name: 'draw',
      input: SMALL_ARGUMENTS,
      output: 'ok',
    })),
    1,
    [tool('draw', 'Draw.', { x: text('Column.') })],
  ),
  shortCalls: agent(
    Array.from({ length: 400 }, () => ({
      name: LONG_NAME,
      input: {},
      output: 'Done.',
    })),
    1,
    [tool(LONG_NAME, 'Click.', {})],
    String,
  ),
  emptySteps: agent(
    Array.from({ length: 80 }, () => ({ name: 'list', input: {}, output: '' })),
    4,
  ),
} as const satisfies Record<string, Conversation>;

const QUESTIONS = 12;
const SHORT_QUESTIONS = 120;
const eachQuestion = (contents: readonly string[], every = 1) => {
  const { messages } = turns(contents);
  return messages.flatMap((_, index) =>
    index % (2 * every) ? [] : [{ messages: messages.slice(0, index + 1) }],
  );
};
const chat = (question: string, answer: string) =>
  eachQuestion(
    Array.from({ length: QUESTIONS }, () => [question, answer]).flat(),
  );

export const CHATS = {
  englishChat: chat('Can you explain that part again, please?', english),
  spanishChat: chat('¿Me explicas otra vez esa parte, por favor?', spanish),
  shortChat: eachQuestion(
    Array.from({ length: SHORT_QUESTIONS }, () => ['go on', 'Done.']).flat(),
    10,
  ),
} as const;
