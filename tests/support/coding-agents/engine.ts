import type { ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

import { OPENAI_LOCAL_READINESS } from '@gyblos/engine-openai/constants';

import {
  contractCompletion,
  DONE,
  FAKE_OPENAI_MODEL,
  finish,
  HEADERS,
  sse,
  startFakeOpenAi,
  usage,
} from '../fake-openai';

const CHARACTERS_PER_TOKEN = 4;
const TASK = /Task-(\d+)/;

interface Tool {
  readonly function: {
    readonly name: string;
    readonly parameters: {
      readonly properties?: Readonly<Record<string, unknown>>;
      readonly required?: readonly string[];
    };
  };
}
export interface Message {
  readonly role: string;
  readonly content: unknown;
}
interface ChatBody {
  readonly messages: readonly Message[];
  readonly tools?: readonly Tool[];
  readonly max_tokens: number;
}
type Tokens = readonly [input: number, output: number];
export interface EngineCall {
  readonly task: string;
  readonly step: number;
  readonly compaction: boolean;
  readonly toolResults: number;
  input: number;
  output: number;
  cut: boolean;
  paid: { readonly least: Tokens; readonly most: Tokens };
  readonly startedAt: number;
  endedAt?: number;
}
export type AgentScript = (step: number, cuts: number) => string | undefined;
export interface AgentEngineOptions {
  readonly script: AgentScript;
  readonly answerMs?: number;
  readonly charactersPerToken?: number;
  readonly closing?: (task: string) => string;
  readonly limited?: (step: number, refused: number) => boolean;
}

export const taskPrompt = (task: string) =>
  `Task-${task}: do the steps, one at a time, and then say the closing word.`;
export const taskFinished = (task: string) => `FINISHED-${task}`;
export const taskOf = (body: string) => TASK.exec(body)?.[1];

const tokens = (text: string) => Math.ceil(text.length / CHARACTERS_PER_TOKEN);
const COMPACTION_PROMPTS = [
  /You are performing a CONTEXT CHECKPOINT COMPACTION/,
  /You MUST summarize the conversation above/,
  /did not fill in the required summary template/,
  /Your task is to create a detailed summary/,
  /Create a concise checkpoint of the user's request/,
  /Create a structured context checkpoint summary/,
  /Update the existing structured summary/,
];
const summaryOf = (task: string, steps: number) =>
  [
    '## Objective',
    `- ${taskPrompt(task)}`,
    '## Requirements',
    '- (none)',
    '## Decisions',
    '- (none)',
    '## Work State',
    '### Completed',
    `- ${steps} steps`,
    '### Active',
    `- Step ${steps + 1}`,
    '### Blocked',
    '- (none)',
    '## Next Move',
    `1. Do step ${steps + 1}`,
    '## Relevant Files',
    '- (none)',
    '## Important Context',
    '- (none)',
  ].join('\n');
const SHELLS: readonly string[] = [
  'bash',
  'exec_command',
  'shell_command',
  'shell',
];

function shellCall(tools: readonly Tool[], command: string) {
  const shell = tools.find((tool) =>
    SHELLS.includes(tool.function.name.toLowerCase()),
  );
  if (!shell) return undefined;
  const { name, parameters } = shell.function;
  const field = parameters.properties?.cmd ? 'cmd' : 'command';
  return {
    name,
    arguments: JSON.stringify({
      [field]: command,
      ...(parameters.properties?.description
        ? { description: 'Do one step' }
        : {}),
    }),
  };
}

export const lastText = (messages: readonly Message[]) =>
  JSON.stringify(messages.at(-1)?.content ?? '');
export const isCompaction = (messages: readonly Message[]) =>
  messages.at(-1)?.role === 'user' &&
  COMPACTION_PROMPTS.some((prompt) => prompt.test(lastText(messages)));

export async function scriptedEngine(
  {
    script,
    answerMs = 0,
    charactersPerToken = CHARACTERS_PER_TOKEN,
    closing = taskFinished,
    limited = () => false,
  }: AgentEngineOptions,
  stepsDone: (task: string) => number,
) {
  const calls: EngineCall[] = [];
  const refusals: { task: string; step: number }[] = [];
  const tasks = new Set<string>();
  const engine = await startFakeOpenAi((response) => {
    const { body } = engine.seen.at(-1)!;
    const chat: ChatBody = JSON.parse(body);
    if (
      lastText(chat.messages) === JSON.stringify(OPENAI_LOCAL_READINESS.prompt)
    )
      contractCompletion('ok')(response);
    else void answer(response, chat);
  });

  async function answer(response: ServerResponse, chat: ChatBody) {
    const startedAt = performance.now();
    const messages = JSON.stringify(chat.messages);
    const [only, ...others] = tasks;
    const task =
      taskOf(messages) ?? (others.length ? undefined : only) ?? 'unknown';
    const compaction = isCompaction(chat.messages);
    tasks.add(task);
    const step = stepsDone(task) + 1;
    const refused = refusals.filter((past) => past.task === task).length;
    if (limited(step, refused)) {
      refusals.push({ task, step });
      return contractCompletion('status-429')(response);
    }
    const cuts = calls.filter((past) => past.task === task && past.cut).length;
    const command = compaction ? undefined : script(step, cuts);
    const call =
      command === undefined ? undefined : shellCall(chat.tools ?? [], command);
    const text = compaction ? summaryOf(task, step) : closing(task);
    const payload = call?.arguments ?? text;
    const wanted = Math.ceil(payload.length / charactersPerToken);
    const output = Math.min(wanted, chat.max_tokens);
    const cut = wanted > chat.max_tokens;
    const input = tokens(messages) + tokens(JSON.stringify(chat.tools ?? []));
    const paid = [input, cut && call ? 1 : output] as const;
    const row: EngineCall = {
      task,
      step,
      compaction,
      toolResults: chat.messages.filter(({ role }) => role === 'tool').length,
      input,
      output,
      cut,
      paid: { least: paid, most: paid },
      startedAt,
    };
    calls.push(row);
    if (answerMs) await delay(answerMs);
    response.once('close', () => (row.endedAt = performance.now()));
    response.writeHead(200, {
      ...HEADERS,
      'content-type': 'text/event-stream',
    });
    const delta = (value: object) =>
      response.write(
        sse({
          object: 'chat.completion.chunk',
          model: FAKE_OPENAI_MODEL,
          choices: [{ index: 0, delta: value, finish_reason: null }],
        }),
      );
    if (call)
      delta({
        role: 'assistant',
        tool_calls: [
          {
            index: 0,
            id: `call_${task}_${calls.length}`,
            type: 'function',
            function: { name: call.name, arguments: '' },
          },
        ],
      });
    for (let at = 0; at < output; at++) {
      const part = payload.slice(
        at * charactersPerToken,
        (at + 1) * charactersPerToken,
      );
      delta(
        call
          ? { tool_calls: [{ index: 0, function: { arguments: part } }] }
          : { content: part },
      );
    }
    response.write(finish(cut ? 'length' : call ? 'tool_calls' : 'stop'));
    response.end(usage(input, output) + DONE);
  }
  return { ...engine, calls, refusals };
}
