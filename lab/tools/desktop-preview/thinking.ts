import {
  MODEL_IDS,
  REASONING_LEVELS,
  type CatalogModelId,
  type ReasoningLevel,
} from '@gyblos/protocol/constants';
import {
  MODEL_CATALOG,
  usesPinnedTokenizer,
  type ReasoningSupport,
} from '@gyblos/protocol/models';

import { PREVIEW_ANSWER } from './markdown-sample';

export type PreviewThinkingState = {
  live: boolean;
  startedAt: number;
  durationMs: number | null;
  text: string;
  reasoningTokens: number | null;
};

const LIVE_DRIP = { CHARS: 3, MS: 90, START: 180 } as const;
type ThinkingStore = {
  states: Map<string, PreviewThinkingState>;
  listeners: Set<() => void>;
};
declare global {
  interface Window {
    previewThinking?: ThinkingStore;
  }
}
function store(): ThinkingStore {
  window.previewThinking ??= { states: new Map(), listeners: new Set() };
  return window.previewThinking;
}

function notify() {
  for (const listener of store().listeners) listener();
}

export function setPreviewThinking(id: string, state: PreviewThinkingState) {
  store().states.set(id, state);
  notify();
}

export function previewThinkingState(id: string) {
  return store().states.get(id) ?? null;
}

export function previewThinkingLive(id: string) {
  return store().states.get(id)?.live === true;
}

export function subscribePreviewThinking(listener: () => void) {
  store().listeners.add(listener);
  return () => {
    store().listeners.delete(listener);
  };
}

export function startLivePreviewThinking(
  id: string,
  full: string,
  elapsedMs: number,
) {
  const startedAt = performance.now() - elapsedMs;
  let shown = Math.min(full.length, LIVE_DRIP.START);
  const show = () =>
    setPreviewThinking(id, {
      live: true,
      startedAt,
      durationMs: null,
      text: full.slice(0, shown),
      reasoningTokens: null,
    });
  show();
  const timer = window.setInterval(() => {
    shown = Math.min(full.length, shown + LIVE_DRIP.CHARS);
    show();
    if (shown >= full.length) window.clearInterval(timer);
  }, LIVE_DRIP.MS);
}

export function previewCatalogId(modelId: string) {
  return MODEL_CATALOG.find(
    (item) => item.id === modelId || item.aliases.includes(modelId),
  )?.id;
}

type PreviewModel = {
  id: string;
  name: string;
  free: boolean;
  catalogId?: CatalogModelId;
  input: number;
  output: number;
};
export type PreviewSelection = {
  modelId: string;
  level: ReasoningLevel;
} | null;

export const PREVIEW_THINKING_MODEL: PreviewModel = {
  id: MODEL_IDS.GLM_5_3_FLASH,
  catalogId: MODEL_IDS.GLM_5_3_FLASH,
  name: MODEL_IDS.GLM_5_3_FLASH,
  free: false,
  input: 0,
  output: 0,
};

const PREVIEW_REASONING: Partial<
  Record<CatalogModelId, Readonly<ReasoningSupport>>
> = {
  [MODEL_IDS.GLM_5_3_FLASH]: {
    levels: [REASONING_LEVELS.OFF, REASONING_LEVELS.HIGH],
    defaultReasoning: REASONING_LEVELS.OFF,
  },
};
const CANNOT_THINK: Readonly<ReasoningSupport> = {
  levels: [REASONING_LEVELS.OFF],
  defaultReasoning: REASONING_LEVELS.OFF,
};

export function previewReasoningSupport(
  catalogId: CatalogModelId | undefined,
): Readonly<ReasoningSupport> {
  if (!catalogId || usesPinnedTokenizer(catalogId)) return CANNOT_THINK;
  const support =
    PREVIEW_REASONING[catalogId] ??
    MODEL_CATALOG.find((item) => item.id === catalogId)?.reasoning;
  return support && support.levels.length >= 2 ? support : CANNOT_THINK;
}

const THINKING_EXAMPLES: readonly string[] = [
  PREVIEW_ANSWER.THINKING_STREAMING,
  PREVIEW_ANSWER.THINKING_DONE,
  PREVIEW_ANSWER.THINKING_LONG,
];
export function previewThinkingDemo(search: string) {
  const example = new URLSearchParams(search).get(PREVIEW_ANSWER.QUERY);
  return example !== null && THINKING_EXAMPLES.includes(example);
}

export function previewThinkingChoice(
  model: PreviewModel,
  selection: PreviewSelection,
  search: string,
) {
  if (!previewThinkingDemo(search))
    return {
      model: {
        ...model,
        catalogId: model.catalogId ?? previewCatalogId(model.id),
      },
      selection,
    };
  return {
    model: PREVIEW_THINKING_MODEL,
    selection:
      selection?.modelId === PREVIEW_THINKING_MODEL.id
        ? selection
        : {
            modelId: PREVIEW_THINKING_MODEL.id,
            level: REASONING_LEVELS.HIGH,
          },
  };
}

export function pollPreviewUntil(
  ready: () => boolean,
  run: () => void,
  everyMs: number,
  limit: number,
) {
  let polls = 0;
  const timer = globalThis.setInterval(() => {
    polls += 1;
    if (ready()) {
      globalThis.clearInterval(timer);
      run();
    } else if (polls >= limit) globalThis.clearInterval(timer);
  }, everyMs);
}

const REASONING_NAMES: Record<ReasoningLevel, string> = {
  [REASONING_LEVELS.OFF]: 'Off',
  [REASONING_LEVELS.LOW]: 'Low',
  [REASONING_LEVELS.MEDIUM]: 'Medium',
  [REASONING_LEVELS.HIGH]: 'High',
};
export function previewReasoningName(level: ReasoningLevel) {
  return REASONING_NAMES[level];
}

const MS_PER_SECOND = 1000;
export function thinkingLabel(
  state: Pick<PreviewThinkingState, 'live' | 'startedAt' | 'durationMs'>,
  now: number,
) {
  if (state.live)
    return `Thinking… ${Math.floor((now - state.startedAt) / MS_PER_SECOND)} s`;
  return `Thought for ${Math.floor((state.durationMs ?? 0) / MS_PER_SECOND)} s`;
}

export function previewOutputSplit(
  output: number | null,
  reasoning: number | null,
) {
  if (output === null || reasoning === null || reasoning > output) return null;
  return { thinking: reasoning, answer: output - reasoning };
}

export const PREVIEW_THINKING_TEXT = {
  PROMPT: 'Explain how to read a text file in Python.',
  SHORT:
    'The question is how to read a text file in Python without leaking the file handle or failing on a bad encoding. A with-block closes the file even when the read fails, so that is the core of the answer. Name the encoding explicitly, because the platform default is not always UTF-8. For a large file, iterate over the lines instead of reading everything at once. Show the short version first, then the line-by-line variant.',
  LONG: [
    'The request is broad, so narrow it before writing anything. Reading a file has three parts: opening, reading and cleaning up. Each part has a common mistake, and the answer should name them.',
    'Opening: a relative path resolves against the working directory, not the script folder. If the path comes from the user, check that it exists and is a regular file first, so the error names the file instead of showing a stack trace.',
    "Encoding: open() uses the locale encoding unless told otherwise. On some systems that is not UTF-8, and a file with accented characters fails in the middle of a read. Passing encoding='utf-8' makes the behaviour the same everywhere. Mention errors='replace' only as a trade-off, since it hides bad bytes.",
    'Cleanup: a with-statement closes the handle when the block ends, including when an exception is raised inside it. Calling open() without a with-block works, but it depends on the garbage collector to close the file, which a long-running process should not rely on.',
    'Size: f.read() loads the whole file into memory. That is fine for a configuration file and wrong for a multi-gigabyte log. Iterating over the file object yields one line at a time with constant memory, which is the default for logs and data dumps.',
    "Newlines: in text mode Python translates \\r\\n to \\n on read. If the exact bytes matter, open the file with 'rb' and decode the parts yourself. The answer should say which mode to pick and why, in one sentence.",
    'Structure: a short summary with the three rules, one complete example for a small file, one for a large file, then the common errors as a list. Each example is a complete program that runs as written, with the imports it needs.',
    "Check the examples: the first reads with a with-block and returns a string; the second iterates the lines and strips the newline with rstrip('\\n'); the error case catches FileNotFoundError and prints one short line. None of them need a third-party package.",
    'Length: the user asked for an example, not a tutorial. Keep the prose to a few sentences per point and stop after the examples and the error list. Leave out async I/O and alternative libraries unless they are asked for.',
    'Final pass: remove any claim I have not checked, make sure the code block is labelled python, and end with the rule to remember: read inside a with-block, name the encoding, and iterate when the file is large.',
  ].join('\n\n'),
  SHORT_ANSWER: [
    '# Read a text file in Python',
    '',
    'Use a `with` block, name the encoding and read line by line for large files.',
    '',
    '```python',
    'with open("notes.txt", encoding="utf-8") as f:',
    '    text = f.read()',
    '```',
    '',
    'For a large file, iterate over the lines instead:',
    '',
    '```python',
    'with open("big.log", encoding="utf-8") as f:',
    '    for line in f:',
    '        print(line.rstrip("\\n"))',
    '```',
  ].join('\n'),
  LONG_ANSWER: [
    '# Read a text file safely',
    '',
    'Three rules cover most cases:',
    '',
    '1. Open the file in a `with` block so it closes even when reading fails.',
    '2. Pass `encoding="utf-8"` so the result does not depend on the machine.',
    '3. Iterate over the lines when the file may be large.',
    '',
    '```python',
    'with open("notes.txt", encoding="utf-8") as f:',
    '    text = f.read()',
    '```',
    '',
    'Common errors:',
    '',
    '- `FileNotFoundError`: the path is relative to the working directory.',
    '- `UnicodeDecodeError`: the file is not UTF-8; check the source encoding.',
  ].join('\n'),
} as const;

export const PREVIEW_THINKING_DURATION_MS = {
  SHORT: 12400,
  LONG: 38000,
} as const;

export const PREVIEW_THINKING_COST = {
  SHORT: '0.003897',
  LONG: '0.008693',
} as const;
