import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { CHANNEL_RECHARGE } from '@gyblos/config/batch-session';
import { BATCH_CHANNEL } from '@gyblos/protocol/batch-channel';

import type { AgentBenchOptions } from '../bench';
import type { GatewayRequest } from '../gateway';
import { CODING_AGENTS, type CodingAgent } from '../tools';

export interface SituationSeen {
  readonly questions: readonly GatewayRequest[];
  readonly compactions: number;
  readonly deposits: readonly bigint[];
  readonly replacedAtomic: bigint;
}
export interface RealSituation {
  readonly name: string;
  readonly agent: CodingAgent;
  readonly bench?: Pick<
    AgentBenchOptions<never>,
    'depositAtomic' | 'offer' | 'args'
  >;
  readonly oneTool?: true;
  readonly firstPart?: string;
  readonly waitMs?: number;
  readonly prepare?: (cwd: string, model: string) => Promise<void>;
  readonly untested: (seen: SituationSeen) => string | undefined;
  readonly blocking?: (seen: SituationSeen) => string | undefined;
}

const SMALL_DEPOSIT = 200_000n;

export const asksOneTool = ({ body }: GatewayRequest) =>
  body.includes('"parallel_tool_calls":false');
interface Turns {
  readonly messages?: readonly { readonly tool_calls?: readonly unknown[] }[];
}
export function gotSeveralTools(question: GatewayRequest) {
  if (!asksOneTool(question)) return false;
  const { messages = [] }: Turns = JSON.parse(question.body);
  return messages.some(({ tool_calls: calls = [] }) => calls.length > 1);
}

const SCHEMA_FILE = 'answer-schema.json';
const SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string' } },
  required: ['answer'],
  additionalProperties: false,
};

const DAYS = 16;
const DAY_LINES = 1300;
const ODD_EVENTS = [
  'a heron slept on the rail of crane 2 until noon',
  'the harbour master lost a red umbrella',
  'a violin was left on the quay',
  'the ferry arrived with no passengers',
  'two sailors painted a door green',
  'a seal climbed onto the pilot boat',
  'the bell of the chapel rang by itself',
  'someone delivered forty loaves of bread to the wrong ship',
] as const;
const dayName = (day: number) =>
  `docs/day-${String(day + 1).padStart(2, '0')}.txt`;
const dayText = (day: number) =>
  Array.from({ length: DAY_LINES }, (_, line) => {
    const clock = `${String(Math.floor(line / 20)).padStart(2, '0')}:${String((line % 20) * 3).padStart(2, '0')}`;
    if (line === 40 + ((day * 97) % 360))
      return `${clock} ${ODD_EVENTS[day % ODD_EVENTS.length]}, on day ${day + 1}`;
    const mixed = (line * 7919 + day * 104_729) % 9973;
    return `${clock} crane ${1 + (mixed % 9)} moved ${2 + (mixed % 37)} containers to berth ${100 + (mixed % 560)}`;
  }).join('\n');
const ANNOUNCED_BYTES = Math.floor(BATCH_CHANNEL.inputBytes / 5) * 4;
assert.ok(
  DAYS * Buffer.byteLength(dayText(0), 'utf8') > ANNOUNCED_BYTES,
  'The long files no longer fill the announced context',
);

const { codex, opencode, claude } = CODING_AGENTS;
export const REAL_SITUATIONS: readonly RealSituation[] = [
  {
    name: 'one-tool',
    agent: opencode,
    oneTool: true,
    prepare: (cwd, model) =>
      writeFile(
        join(cwd, 'opencode.json'),
        JSON.stringify({
          provider: {
            gyblos: {
              models: { [model]: { options: { parallel_tool_calls: false } } },
            },
          },
        }),
      ),
    untested: ({ questions }) =>
      questions.some(asksOneTool)
        ? undefined
        : 'The tool never asked for one call at a time',
  },
  {
    name: 'json',
    agent: codex,
    bench: {
      offer: ['options = ["json_schema", "json_with_tools"]'],
      args: ([command, ...rest], cwd) => [
        command!,
        '--output-schema',
        join(cwd, SCHEMA_FILE),
        ...rest,
      ],
    },
    prepare: (cwd) => writeFile(join(cwd, SCHEMA_FILE), JSON.stringify(SCHEMA)),
    untested: ({ questions }) =>
      questions.some(({ body }) => body.includes('"type":"json_schema"'))
        ? undefined
        : 'The tool never asked for a JSON schema',
  },
  {
    name: 'long',
    agent: claude,
    bench: { depositAtomic: SMALL_DEPOSIT },
    waitMs: CHANNEL_RECHARGE.questionWaitMs,
    firstPart: `Before the first part, read ${dayName(0)} to ${dayName(DAYS - 1)} whole, in order, one file per command with \`cat\`. Each one has one odd event. Write \`docs/odd.md\` with one line per day that tells it. The odd events have no word in common, so do not search for them with a command.`,
    prepare: async (cwd) => {
      await mkdir(join(cwd, 'docs'), { recursive: true });
      for (let day = 0; day < DAYS; day++)
        await writeFile(join(cwd, dayName(day)), dayText(day));
    },
    untested: ({ compactions, deposits }) => {
      if (compactions === 0) return 'The conversation was never compacted';
      return deposits.some((deposit) => deposit > SMALL_DEPOSIT)
        ? undefined
        : 'The channel was never recharged';
    },
    blocking: ({ replacedAtomic }) =>
      replacedAtomic > 0n
        ? 'Gyblos replaced the channel instead of recharging it'
        : undefined,
  },
];
